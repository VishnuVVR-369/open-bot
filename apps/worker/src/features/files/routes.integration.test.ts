import { createHash, randomUUID } from "node:crypto";
import { teammates as teammateRows } from "@open-bot/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rpcEnabled, rpcHarness, failure } from "../../testing/rpc";

describe.skipIf(!rpcEnabled)("worker internal API, end to end", () => {
  const h = rpcHarness();
  const { db, files, lockedFolders, uploads, worker, newTeammate, racedWhileLocked } = h;

  /** A finished upload, as the phone makes one before adding it to a folder. */
  async function uploaded(name: string, text: string) {
    const data = Buffer.from(text);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const id = randomUUID();
    await uploads.put({ id, name, mime: "text/plain", size: data.length, sha256, data });
    return id;
  }

  it("files: lists, reads, never overwrites, and keeps what the system needs", async () => {
    const listing = await worker.files.list({ path: "/home/agent/shared" });
    expect(listing.entries).toEqual([
      {
        name: "notes.md",
        path: "/home/agent/shared/notes.md",
        isDirectory: false,
        modifiedAt: "2026-11-08T00:00:00.000Z",
      },
    ]);
    expect(await worker.files.read({ path: "/home/agent/shared/notes.md" })).toEqual({
      path: "/home/agent/shared/notes.md",
      dataBase64: "aGk=",
    });
    expect(
      await worker.files.put({ dir: "/home/agent/shared", name: "notes.md", dataBase64: "eW8=" }),
    ).toEqual({ path: "/home/agent/shared/notes (2).md" });
    await worker.files.write({ path: "/home/agent/shared/new.txt", dataBase64: "" });
    await worker.files.remove({ path: "/home/agent/shared/new.txt" });
    expect(files.has("/home/agent/shared/new.txt")).toBe(false);
    expect(await failure(worker.files.read({ path: "/etc/passwd" }))).toEqual({
      status: 400,
      message: "Path must be inside /home/agent",
    });
    expect(await failure(worker.files.list({ path: "/home/agent/.codex" }))).toMatchObject({
      status: 403,
    });
    // Other spellings of a path are made canonical before any check, or refused.
    for (const path of [
      "/home/agent//.codex/auth.json",
      "/home/agent/.codex/",
      "/home/agent//.codex",
    ])
      expect(await failure(worker.files.read({ path }))).toMatchObject({ status: 403 });
    for (const path of [
      "/home/agent/./.codex/auth.json",
      "/home/agent/shared/.",
      "/home/agent/../etc",
    ])
      expect(await failure(worker.files.read({ path }))).toEqual({
        status: 400,
        message: "Invalid path",
      });
    expect(await failure(worker.files.read({ path: "home/bot/shared/notes.md" }))).toMatchObject({
      status: 400,
    });
    expect(await failure(worker.files.remove({ path: "/home/agent//shared/" }))).toEqual({
      status: 403,
      message: "That folder is part of how the computer works.",
    });
    // Only `.codex` itself is private, not a folder whose name starts the same way.
    expect(await worker.files.list({ path: "/home/agent/.codex-notes" })).toEqual({
      path: "/home/agent/.codex-notes",
      entries: [],
    });
    const created = await newTeammate("Hopper", "admiral");
    const [row] = await db.select().from(teammateRows).where(eq(teammateRows.id, created.id));
    expect(
      await failure(worker.files.remove({ path: `/home/agent/teammates/${row!.slug}` })),
    ).toMatchObject({ status: 403 });
  });

  it("files: a folder that isn't there yet lists as empty, and other failures still fail", async () => {
    // A new computer: nothing has been saved in shared/uploads, so the folder doesn't exist.
    expect(await worker.files.list({ path: "/home/agent/shared/uploads" })).toEqual({
      path: "/home/agent/shared/uploads",
      entries: [],
    });
    expect(await failure(worker.files.list({ path: "/home/agent/shared/notes.md" }))).toEqual({
      status: 500,
      message: "Not a directory (os error 20)",
    });
  });

  it("files: adds an upload to a folder once, under a name that isn't taken", async () => {
    await worker.files.write({ path: "/home/agent/shared/todo.md", dataBase64: "" });
    const uploadId = await uploaded("todo.md", "from the phone");
    const added = await worker.files.add({ uploadId, dir: "/home/agent/shared/" });
    expect(added).toEqual({ path: "/home/agent/shared/todo (2).md" });
    expect(Buffer.from(files.get(added.path)!, "base64").toString()).toBe("from the phone");
    // The answer was lost and the phone adds it again: the same file, not "todo (3).md".
    expect(await worker.files.add({ uploadId, dir: "/home/agent/shared" })).toEqual(added);
    expect(files.has("/home/agent/shared/todo (3).md")).toBe(false);
    await worker.files.remove({ path: added.path });
  });

  it("files: says why an upload can't be added", async () => {
    const uploadId = await uploaded("plan.txt", "the plan");
    expect(
      await failure(worker.files.add({ uploadId: randomUUID(), dir: "/home/agent/shared" })),
    ).toEqual({ status: 409, message: "That upload isn't here anymore. Upload the file again." });
    expect(await failure(worker.files.add({ uploadId, dir: "/home/agent/shared/gone" }))).toEqual({
      status: 404,
      message: "That folder isn't there anymore.",
    });
    expect(await failure(worker.files.add({ uploadId, dir: "/etc" }))).toEqual({
      status: 400,
      message: "Path must be inside /home/agent",
    });
    expect(await failure(worker.files.add({ uploadId, dir: "/home/agent/.codex" }))).toMatchObject({
      status: 403,
    });
  });

  it("files: a teammate's workspace that isn't there yet is made for the first file added", async () => {
    const created = await newTeammate("Lovelace", "analyst");
    const [row] = await db.select().from(teammateRows).where(eq(teammateRows.id, created.id));
    const workspace = `/home/agent/teammates/${row!.slug}`;
    // A new teammate who hasn't run yet: their workspace lists as empty, and adding to it works.
    expect(await worker.files.list({ path: workspace })).toEqual({ path: workspace, entries: [] });
    const uploadId = await uploaded("brief.md", "the brief");
    expect(await worker.files.add({ uploadId, dir: workspace })).toEqual({
      path: `${workspace}/brief.md`,
    });
    expect(
      await worker.files.put({ dir: "/home/agent/shared/uploads", name: "a.txt", dataBase64: "" }),
    ).toEqual({ path: "/home/agent/shared/uploads/a.txt" });
    // A folder that isn't one the computer keeps isn't brought back by adding to it.
    expect(
      await failure(
        worker.files.put({ dir: "/home/agent/teammates/gone", name: "a.txt", dataBase64: "" }),
      ),
    ).toEqual({ status: 404, message: "That folder isn't there anymore." });
  });

  it("files: two files with one name added to a folder at once both keep theirs", async () => {
    const first = await uploaded("receipt.txt", "first");
    const second = await uploaded("receipt.txt", "second");
    const added = await racedWhileLocked(
      "select pg_advisory_xact_lock(hashtextextended($1, 0))",
      () => [
        worker.files.add({ uploadId: first, dir: "/home/agent/shared" }),
        worker.files.add({ uploadId: second, dir: "/home/agent/shared" }),
      ],
      ["folder:/home/agent/shared"],
    );
    expect(added.map((entry) => entry.path).sort()).toEqual([
      "/home/agent/shared/receipt (2).txt",
      "/home/agent/shared/receipt.txt",
    ]);
    const texts = added.map((entry) => Buffer.from(files.get(entry.path)!, "base64").toString());
    expect(texts.sort()).toEqual(["first", "second"]);
  });

  it("files: says so when the computer's own permissions refuse a change, and a gone file is deleted", async () => {
    const locked = "/home/agent/shared/locked";
    files.set(`${locked}/inner.txt`, "aGk=");
    lockedFolders.add(locked);
    try {
      expect(await failure(worker.files.remove({ path: `${locked}/inner.txt` }))).toEqual({
        status: 403,
        message: "The computer doesn't allow deleting that.",
      });
      expect(
        await failure(worker.files.put({ dir: locked, name: "new.txt", dataBase64: "aGk=" })),
      ).toEqual({
        status: 403,
        message: "The computer doesn't allow adding files to that folder.",
      });
      const uploadId = await uploaded("refused.txt", "refused");
      expect(await failure(worker.files.add({ uploadId, dir: locked }))).toEqual({
        status: 403,
        message: "The computer doesn't allow adding files to that folder.",
      });
      // Refused, not copied: once the folder allows it, the same upload goes in.
      lockedFolders.delete(locked);
      expect(await worker.files.add({ uploadId, dir: locked })).toEqual({
        path: `${locked}/refused.txt`,
      });
    } finally {
      lockedFolders.delete(locked);
    }
    // Deleting what's already gone, like a retry after a lost answer, is done rather than failed.
    await worker.files.remove({ path: `${locked}/inner.txt` });
    expect(await worker.files.remove({ path: `${locked}/inner.txt` })).toEqual({ ok: true });
  });
});
