import { LOCKS, lockUntilCommit, teammates } from "@open-bot/db";
import { COMPUTER_PATHS, standingFolder, undeletablePath } from "@open-bot/domain";
import { isNull } from "drizzle-orm";
import type { Context } from "../../context";
import { sanitizeFileName, type UploadService } from "../uploads";
import { WorkerError } from "../../core/errors";
import { isMissingPath, isPermissionDenied } from "../../codex/files";

export class FileError extends WorkerError {}

/**
 * Only files inside the computer's home folders can be read or listed. The path is made canonical
 * first ("//" and a trailing "/" go), and "." or ".." refused, so a spelling like
 * `/home/agent//.codex` or `/home/agent/shared/.` can't get past the checks here or the protected
 * folders, which compare exact paths.
 */
export function safePath(path: string): string {
  if (!path.startsWith("/") || path.includes("\0"))
    throw new FileError(400, "Path must be inside /home/agent");
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment === "." || segment === ".."))
    throw new FileError(400, "Invalid path");
  const normalized = `/${segments.join("/")}`;
  if (normalized !== "/home/agent" && !normalized.startsWith("/home/agent/"))
    throw new FileError(400, "Path must be inside /home/agent");
  const codex = COMPUTER_PATHS.codexHome;
  if (normalized === codex || normalized.startsWith(`${codex}/`))
    throw new FileError(403, "That folder is private to Codex");
  return normalized;
}

/** "notes.md" becomes "notes (2).md" when the name is taken, so nothing is overwritten. */
export function freeFileName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let fileName = name;
  for (let i = 2; taken.has(fileName); i += 1) fileName = `${stem} (${i})${ext}`;
  return fileName;
}

const CANT_DELETE = "The computer doesn't allow deleting that.";
const CANT_ADD = "The computer doesn't allow adding files to that folder.";
const CANT_CHANGE = "The computer doesn't allow changing that file.";

/**
 * Turns the computer refusing a change by its own permissions into a refusal that says so, for
 * the owner to read; any other failure passes through as it was.
 */
function refused(message: string) {
  return (error: unknown): never => {
    if (isPermissionDenied(error)) throw new FileError(403, message);
    throw error;
  };
}

/** The owner's view of the computer's files, through Codex's file system API. */
export class FileService {
  constructor(
    private readonly ctx: Pick<Context, "codex" | "db">,
    private readonly uploads: Pick<UploadService, "copyTo">,
  ) {}

  /**
   * A folder's visible entries, with when each was last changed. A folder that isn't there yet
   * (nothing has been saved in it on a new computer, or it was just removed) is empty.
   */
  async list(folder: string = COMPUTER_PATHS.teammatesRoot) {
    const path = safePath(folder);
    const client = await this.ctx.codex.ready();
    const entries = await client.request("fs/readDirectory", { path }).then(
      (listing) => listing.entries,
      (error: unknown) => {
        if (isMissingPath(error)) return [];
        throw error;
      },
    );
    const detailed = await Promise.all(
      entries
        .filter((entry) => !entry.fileName.startsWith("."))
        .map(async (entry) => {
          // An entry can go between the listing and this lookup, or be unreadable: it is still
          // listed, without a date, rather than failing the whole folder.
          const meta = await client
            .request("fs/getMetadata", { path: `${path}/${entry.fileName}` })
            .catch(() => null);
          return {
            name: entry.fileName,
            path: `${path}/${entry.fileName}`,
            isDirectory: entry.isDirectory,
            modifiedAt: meta?.modifiedAtMs ? new Date(meta.modifiedAtMs).toISOString() : null,
          };
        }),
    );
    return { path, entries: detailed };
  }

  async read(file: string) {
    const path = safePath(file);
    const client = await this.ctx.codex.ready();
    try {
      const { dataBase64 } = await client.request("fs/readFile", { path });
      return { path, dataBase64 };
    } catch (error) {
      if (isMissingPath(error)) throw new FileError(404, "That file isn't there anymore.");
      throw error;
    }
  }

  async write(file: string, dataBase64: string): Promise<void> {
    const path = safePath(file);
    const client = await this.ctx.codex.ready();
    await client.request("fs/writeFile", { path, dataBase64 }).catch(refused(CANT_CHANGE));
  }

  /** Add a file to a folder under a name that isn't taken; returns where it went. */
  async put(folder: string, name: string, dataBase64: string): Promise<string> {
    const dir = safePath(folder);
    // Woken and read first, so a slow wake doesn't hold a connection and the folder for its whole
    // length, and nothing inside the transaction asks the pool for a second connection.
    await this.ctx.codex.ready();
    const active = await this.activeSlugs();
    return this.ctx.db.transaction(async (tx) => {
      await lockUntilCommit(tx, LOCKS.folder(dir));
      const path = await this.freePath(dir, name, active);
      const client = await this.ctx.codex.ready();
      await client.request("fs/writeFile", { path, dataBase64 }).catch(refused(CANT_ADD));
      return path;
    });
  }

  /**
   * Add a finished upload (`PUT /api/uploads/<id>`) to a folder under a name that isn't taken, as
   * the phone does: the upload is retried until it's whole, then copied here once, so adding it
   * again after a lost answer returns the same path.
   */
  async addUpload(uploadId: string, folder: string): Promise<string> {
    const dir = safePath(folder);
    await this.ctx.codex.ready();
    const active = await this.activeSlugs();
    return this.uploads.copyTo(uploadId, dir, async (upload) => {
      const path = await this.freePath(dir, upload.name, active);
      const client = await this.ctx.codex.ready();
      await client
        .request("fs/copy", { sourcePath: upload.path, destinationPath: path })
        .catch(refused(CANT_ADD));
      return path;
    });
  }

  /**
   * Where a file named `name` can go in `dir` without replacing one. A folder that belongs on the
   * computer but isn't there yet (a new teammate's workspace before their first run) is made;
   * any other missing folder was removed, so adding to it fails rather than bringing it back.
   * It runs inside a transaction that holds the folder, so the active teammates (`active`) are
   * read before it: a second pooled connection taken here could wait on callers holding the rest.
   */
  private async freePath(dir: string, name: string, active: string[]): Promise<string> {
    const client = await this.ctx.codex.ready();
    const entries = await client.request("fs/readDirectory", { path: dir }).then(
      (listing) => listing.entries,
      async (error: unknown) => {
        if (!isMissingPath(error)) throw error;
        if (!standingFolder(dir, active))
          throw new FileError(404, "That folder isn't there anymore.");
        await client
          .request("fs/createDirectory", { path: dir, recursive: true })
          .catch(refused(CANT_ADD));
        return [];
      },
    );
    const taken = new Set(entries.map((entry) => entry.fileName));
    return `${dir}/${freeFileName(sanitizeFileName(name), taken)}`;
  }

  private async activeSlugs(): Promise<string[]> {
    const active = await this.ctx.db
      .select({ slug: teammates.slug })
      .from(teammates)
      .where(isNull(teammates.archivedAt));
    return active.map((teammate) => teammate.slug);
  }

  /** Remove a file or folder, except folders the system needs, like a teammate's workspace. */
  async remove(file: string): Promise<void> {
    const path = safePath(file);
    const problem = undeletablePath(path, await this.activeSlugs());
    if (problem) throw new FileError(403, problem);
    const client = await this.ctx.codex.ready();
    await client.request("fs/remove", { path, recursive: true }).catch((error: unknown) => {
      // Already gone (a retry after a lost answer, or a teammate deleted it): what was asked is done.
      if (isMissingPath(error)) return;
      refused(CANT_DELETE)(error);
    });
  }
}
