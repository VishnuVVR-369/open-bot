import { COMPUTER_PATHS, undeletablePath } from "@open-bot/domain";
import type { Href } from "expo-router";
import { callAnswer, errorMessage } from "../../lib/errors";

/** The top of what Files shows: the computer's home folder. */
export const ROOT = "/home/bot";

/** A file or folder in a listing (`files.list`). */
export interface FolderEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  modifiedAt: string | null;
}

/** A teammate, as Files names their workspace. */
export interface WorkspaceOwner {
  slug: string;
  name: string;
}

/** A folder in the app. The top is plain `/files`, so it's one place in the history. */
export function folderHref(path: string): Href {
  return path === ROOT ? "/files" : `/files?path=${encodeURIComponent(path)}`;
}

/** A teammate's workspace folder in Files, from their profile. */
export const workspaceHref = (slug: string): Href => folderHref(COMPUTER_PATHS.workspace(slug));

/**
 * The folder a link asks for, inside the home folder and without a trailing slash; anything else
 * (no path, another place, `..`) is the top. The server checks again, so this only keeps the
 * screen's title and crumbs right.
 */
export function folderFromParam(param: string | string[] | undefined): string {
  const raw = (Array.isArray(param) ? param[0] : param)?.trim() ?? "";
  const path = raw.replace(/\/+$/, "");
  if (!path.startsWith(`${ROOT}/`) || path.split("/").includes("..")) return ROOT;
  return path;
}

/** The teammate whose workspace `path` is, if it's one (`/home/bot/bots/<slug>`). */
export function workspaceOwner<T extends WorkspaceOwner>(path: string, teammates: T[]): T | null {
  const slug = new RegExp(`^${COMPUTER_PATHS.teammatesRoot}/([^/]+)$`).exec(path)?.[1];
  return (slug && teammates.find((teammate) => teammate.slug === slug)) || null;
}

/** What a folder is called: "Computer" at the top, "Rex's workspace", or its own name. */
export function folderLabel(path: string, teammates: WorkspaceOwner[]): string {
  if (path === ROOT) return "Computer";
  const owner = workspaceOwner(path, teammates);
  if (owner) return `${owner.name}'s workspace`;
  return path.split("/").pop() || path;
}

/** The folders from the top down to `path`, each with its name, for the crumbs over a listing. */
export function crumbs(
  path: string,
  teammates: WorkspaceOwner[],
): { path: string; label: string }[] {
  const parts = path.slice(ROOT.length).split("/").filter(Boolean);
  return [ROOT, ...parts.map((_, index) => `${ROOT}/${parts.slice(0, index + 1).join("/")}`)].map(
    (crumb) => ({ path: crumb, label: folderLabel(crumb, teammates) }),
  );
}

/** The route a folder in Files is, in the app's stack. */
export const FOLDER_ROUTE = "files/index";

/**
 * How many screens back `target` is, when the folders you came down through are still open behind
 * this one (the last route), so a crumb goes back instead of piling up another copy; or null when
 * it isn't one of them, as when Files opened straight into a teammate's workspace.
 */
export function stepsBackTo(
  routes: readonly { name: string; params?: object }[],
  target: string,
): number | null {
  for (let index = routes.length - 2; index >= 0; index -= 1) {
    const route = routes[index]!;
    if (route.name !== FOLDER_ROUTE) return null;
    const param = (route.params as { path?: string } | undefined)?.path;
    if (folderFromParam(param) === target) return routes.length - 1 - index;
  }
  return null;
}

/** The folder `path` is in, or null at the top. */
export function parentFolder(path: string): string | null {
  if (path === ROOT) return null;
  return path.slice(0, path.lastIndexOf("/")) || ROOT;
}

/**
 * Whether files can be uploaded here. Not at the top, as on the web: the home folder holds the
 * computer's own folders, and files belong in one of them.
 */
export const canUploadTo = (path: string) => path !== ROOT;

/** Folders first, then files, each by name, as the web lists them. */
export function sortEntries<T extends FolderEntry>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) =>
    a.isDirectory === b.isDirectory
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      : a.isDirectory
        ? -1
        : 1,
  );
}

/**
 * Why an entry can't be deleted (the computer's own folders, and the workspace of a teammate who
 * isn't archived), or null when it can. The same rule the server applies; the phone hides Delete
 * for these, and still shows the server's words if it refuses something else.
 */
export function cantDelete(entry: Pick<FolderEntry, "path">, teammates: WorkspaceOwner[]) {
  return undeletablePath(
    entry.path,
    teammates.map((teammate) => teammate.slug),
  );
}

/** What deleting asks first, in the web's words. Nothing on the computer can be brought back. */
export function deleteQuestion(entry: Pick<FolderEntry, "isDirectory">, label: string) {
  return {
    title: `Delete ${label}?`,
    body: `${
      entry.isDirectory
        ? "The folder and everything in it are removed from the computer."
        : "The file is removed from the computer."
    } This can't be undone.`,
  };
}

/**
 * The computer couldn't be reached: it's offline, or didn't wake in time (`SERVICE_UNAVAILABLE`,
 * or a 502 from in front of open-bot). Asking again wakes it, so it's worth a Try again.
 */
export function isComputerAway(error: unknown): boolean {
  const { status, code } = callAnswer(error);
  return code === "SERVICE_UNAVAILABLE" || status === 503 || status === 502;
}

/** What a failed change to a file says: that the computer is away, or the server's own words. */
export function fileActionError(error: unknown): string {
  if (isComputerAway(error)) return "Couldn't reach the computer. Try again in a moment.";
  return errorMessage(error);
}

/**
 * What a failed download of a file says, from the phone's download error ("Unable to download a
 * file: HTTP 404"): gone, signed out, the computer away, or the connection.
 */
export function downloadProblem(error: unknown): string {
  const status = Number(/HTTP (\d{3})/.exec(error instanceof Error ? error.message : "")?.[1]);
  if (status === 404) return "That file isn't there anymore.";
  if (status === 401) return "Sign in again to get files.";
  if (status === 403) return "That file is private to the computer.";
  if (status === 502 || status === 503)
    return "Couldn't reach the computer. Try again in a moment.";
  if (status >= 400) return `The file couldn't be downloaded (${status}).`;
  return "Couldn't download it. Check your connection and try again.";
}
