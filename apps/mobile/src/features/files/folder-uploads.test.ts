import { MAX_UPLOAD_BYTES } from "@open-bot/domain";
import { describe, expect, it, vi } from "vitest";
import { ADD_DELAYS_MS, createFolderUploads, type FolderUploadDeps } from "./folder-uploads";

const photo = { uri: "file:///photo.jpg", name: "photo.jpg", mime: "image/jpeg", size: 10 };
const notes = { uri: "file:///notes.md", name: "notes.md", mime: "text/markdown", size: 5 };

/** An API error as the phone's client throws it: `defined` when the contract declares its code. */
const callError = (status: number, code: string, message: string, defined = false) =>
  Object.assign(new Error(message), { status, code, message, defined });

function setup(overrides: Partial<FolderUploadDeps> = {}) {
  let id = 0;
  const deps = {
    upload: vi.fn<FolderUploadDeps["upload"]>(async (_file, { onProgress }) => {
      onProgress(0.5);
      return {
        kind: "complete",
        attachment: { name: "x", path: "/home/agent/shared/uploads/x", mime: "x", size: 1 },
      };
    }),
    add: vi.fn<FolderUploadDeps["add"]>(async (uploadId, dir) => ({ path: `${dir}/${uploadId}` })),
    newId: () => `id-${(id += 1)}`,
    onAdded: vi.fn(),
    sleep: vi.fn(async () => {}),
  };
  // Every stand-in is a `vi.fn`, overrides too, so the tests can read their calls.
  Object.assign(deps, overrides);
  const uploads = createFolderUploads(deps);
  const settled = () =>
    vi.waitFor(() => {
      expect(
        uploads.snapshot().every((item) => item.phase === "done" || item.phase === "failed"),
      ).toBe(true);
    });
  return { deps, uploads, settled };
}

describe("uploading into a folder", () => {
  it("sends each file, then adds it to its folder by its upload id", async () => {
    const { deps, uploads, settled } = setup();
    uploads.start("/home/agent/shared", [photo, notes]);
    await settled();
    expect(uploads.snapshot().map(({ phase, path }) => ({ phase, path }))).toEqual([
      { phase: "done", path: "/home/agent/shared/id-2" },
      { phase: "done", path: "/home/agent/shared/id-4" },
    ]);
    expect(deps.upload).toHaveBeenCalledWith(photo, expect.objectContaining({ uploadId: "id-2" }));
    expect(deps.add.mock.calls).toEqual([
      ["id-2", "/home/agent/shared"],
      ["id-4", "/home/agent/shared"],
    ]);
    expect(deps.onAdded).toHaveBeenCalledWith("/home/agent/shared");
  });

  it("sends one file at a time", async () => {
    let finish!: () => void;
    const { deps, uploads, settled } = setup({
      upload: vi.fn(async () => {
        await new Promise<void>((done) => (finish = done));
        return {
          kind: "complete" as const,
          attachment: { name: "x", path: "/x", mime: "x", size: 1 },
        };
      }),
    });
    uploads.start("/home/agent/shared", [photo, notes]);
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledTimes(1));
    expect(uploads.snapshot().map((item) => item.phase)).toEqual(["uploading", "queued"]);
    finish();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledTimes(2));
    finish();
    await settled();
  });

  it("fails a file too big to upload at once, and never sends it", async () => {
    const { deps, uploads, settled } = setup();
    uploads.start("/home/agent/shared", [{ ...photo, size: MAX_UPLOAD_BYTES + 1 }]);
    await settled();
    expect(uploads.snapshot()[0]).toMatchObject({ phase: "failed" });
    expect(uploads.snapshot()[0]!.error).toMatch(/^Files can be up to/);
    uploads.retry(uploads.snapshot()[0]!.key);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it("adds it again under the same id when the answer was lost, so no second copy is made", async () => {
    const add = vi
      .fn<FolderUploadDeps["add"]>()
      .mockRejectedValueOnce(new TypeError("Network request failed"))
      .mockResolvedValueOnce({ path: "/home/agent/shared/photo.jpg" });
    const { deps, uploads, settled } = setup({ add });
    uploads.start("/home/agent/shared", [photo]);
    await settled();
    expect(add.mock.calls).toEqual([
      ["id-2", "/home/agent/shared"],
      ["id-2", "/home/agent/shared"],
    ]);
    expect(deps.sleep).toHaveBeenCalledWith(ADD_DELAYS_MS[0]);
    expect(uploads.snapshot()[0]).toMatchObject({
      phase: "done",
      path: "/home/agent/shared/photo.jpg",
    });
  });

  it("stops at what the server refuses, in its words, and a retry only adds it again", async () => {
    const add = vi
      .fn<FolderUploadDeps["add"]>()
      .mockRejectedValueOnce(callError(404, "NOT_FOUND", "That folder isn't there anymore.", true))
      .mockResolvedValueOnce({ path: "/home/agent/shared/photo.jpg" });
    const { deps, uploads, settled } = setup({ add });
    uploads.start("/home/agent/shared", [photo]);
    await settled();
    const [failed] = uploads.snapshot();
    expect(failed).toMatchObject({
      phase: "failed",
      uploaded: true,
      error: "That folder isn't there anymore.",
    });
    expect(add).toHaveBeenCalledTimes(1);
    uploads.retry(failed!.key);
    await settled();
    expect(uploads.snapshot()[0]).toMatchObject({ phase: "done" });
    // The bytes were already on the computer: they weren't sent again.
    expect(deps.upload).toHaveBeenCalledTimes(1);
  });

  it("sends the file again under a new id when its upload can't be added anymore", async () => {
    const gone = "That upload isn't here anymore. Upload the file again.";
    const add = vi
      .fn<FolderUploadDeps["add"]>()
      .mockRejectedValueOnce(callError(409, "STATE_CONFLICT", gone))
      .mockResolvedValueOnce({ path: "/home/agent/shared/photo.jpg" });
    const { deps, uploads, settled } = setup({ add });
    uploads.start("/home/agent/shared", [photo]);
    await settled();
    const [failed] = uploads.snapshot();
    expect(failed).toMatchObject({ phase: "failed", uploaded: false, error: gone });
    expect(deps.sleep).not.toHaveBeenCalled();
    uploads.retry(failed!.key);
    await settled();
    expect(uploads.snapshot()[0]).toMatchObject({ phase: "done" });
    expect(deps.upload.mock.calls.map(([, options]) => options.uploadId)).toEqual(["id-2", "id-3"]);
    expect(add.mock.calls.map(([uploadId]) => uploadId)).toEqual(["id-2", "id-3"]);
  });

  it("says the computer is away when it stays unreachable", async () => {
    const add = vi.fn(async () => {
      throw callError(503, "SERVICE_UNAVAILABLE", "The operation did not respond in time.");
    });
    const { uploads, settled } = setup({ add });
    uploads.start("/home/agent/shared", [photo]);
    await settled();
    expect(add).toHaveBeenCalledTimes(ADD_DELAYS_MS.length + 1);
    expect(uploads.snapshot()[0]!.error).toBe(
      "Couldn't reach the computer. Try again in a moment.",
    );
  });

  it("says why an upload failed, and sends it again under the same id on retry", async () => {
    const upload = vi
      .fn<FolderUploadDeps["upload"]>()
      .mockResolvedValueOnce({ kind: "failed", message: "Files can be up to 40 MB." })
      .mockResolvedValueOnce({ kind: "signedOut" })
      .mockResolvedValueOnce({
        kind: "complete",
        attachment: { name: "x", path: "/x", mime: "x", size: 1 },
      });
    const { uploads, settled } = setup({ upload });
    uploads.start("/home/agent/shared", [photo]);
    await settled();
    expect(uploads.snapshot()[0]!.error).toBe("Files can be up to 40 MB.");
    uploads.retry(uploads.snapshot()[0]!.key);
    await settled();
    expect(uploads.snapshot()[0]!.error).toBe("Sign in again to upload files.");
    uploads.retry(uploads.snapshot()[0]!.key);
    await settled();
    expect(uploads.snapshot()[0]!.phase).toBe("done");
    expect(new Set(upload.mock.calls.map(([, options]) => options.uploadId))).toEqual(
      new Set(["id-2"]),
    );
  });

  it("cancels one being sent, and goes on to the next", async () => {
    const { deps, uploads, settled } = setup({
      upload: vi.fn(async (_file, { signal }) => {
        if (deps.upload.mock.calls.length === 1)
          await new Promise<void>((done) => signal.addEventListener("abort", () => done()));
        return signal.aborted
          ? { kind: "failed" as const, message: "Cancelled." }
          : {
              kind: "complete" as const,
              attachment: { name: "x", path: "/x", mime: "x", size: 1 },
            };
      }),
    });
    uploads.start("/home/agent/shared", [photo, notes]);
    await vi.waitFor(() => expect(uploads.snapshot()[0]!.phase).toBe("uploading"));
    uploads.dismiss(uploads.snapshot()[0]!.key);
    await settled();
    expect(uploads.snapshot().map((item) => item.file.name)).toEqual(["notes.md"]);
    expect(deps.add).toHaveBeenCalledTimes(1);
  });

  it("forgets the ones that arrived once the folder lists them, and nothing else", async () => {
    const { uploads, settled } = setup();
    uploads.start("/home/agent/shared", [photo, notes]);
    uploads.start("/home/agent/shared/downloads", [photo]);
    await settled();
    uploads.settle("/home/agent/shared", new Set(["/home/agent/shared/id-2"]));
    expect(uploads.snapshot().map((item) => item.path)).toEqual([
      "/home/agent/shared/id-4",
      "/home/agent/shared/downloads/id-6",
    ]);
  });

  it("stops and forgets everything on clear, as signing out does", async () => {
    const signals: AbortSignal[] = [];
    const { uploads } = setup({
      upload: vi.fn(async (_file, { signal }) => {
        signals.push(signal);
        return new Promise<never>(() => {});
      }),
    });
    uploads.start("/home/agent/shared", [photo, notes]);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    uploads.clear();
    expect(signals[0]!.aborted).toBe(true);
    expect(uploads.snapshot()).toEqual([]);
  });
});
