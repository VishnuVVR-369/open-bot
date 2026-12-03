import { MOBILE_API_VERSION } from "@open-bot/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ digest: vi.fn(), createTask: vi.fn(), headers: vi.fn() }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "11111111-1111-4111-8111-111111111111" }));
vi.mock("expo-file-system", () => ({
  File: class {
    size = 4;
    digest = native.digest;
    createUploadTask = native.createTask;
  },
  UploadType: { BINARY_CONTENT: 0 },
}));
vi.mock("../../lib/api", () => ({ api: { uploads: { status: vi.fn() } } }));
vi.mock("../../lib/auth", () => ({ requestHeaders: native.headers }));
vi.mock("../../lib/config", () => ({ APP_URL: "http://localhost:3000" }));

import { checkVersionAgain, versionMismatch } from "../../lib/version-check";
import { uploadAttachment } from "./uploads";

const file = { uri: "file:///picked.txt", name: "picked.txt", mime: "text/plain", size: 4 };
beforeEach(() => {
  vi.clearAllMocks();
  native.digest.mockResolvedValue("a".repeat(64));
  native.headers.mockResolvedValue({ cookie: "session=test" });
});

describe("native attachment uploads", () => {
  it("reports an unreadable picked file instead of leaving its chip uploading forever", async () => {
    native.digest.mockRejectedValue(new Error("file permission was revoked"));
    const result = await uploadAttachment(file, {
      signal: new AbortController().signal,
      onProgress: vi.fn(),
    });
    expect(result).toEqual({ kind: "failed", message: "Couldn't read this file. Pick it again." });
    expect(native.createTask).not.toHaveBeenCalled();
  });

  it("doesn't upload a file removed while its session headers were loading", async () => {
    const controller = new AbortController();
    native.headers.mockImplementation(async () => {
      controller.abort();
      return { cookie: "session=test" };
    });
    const result = await uploadAttachment(file, { signal: controller.signal, onProgress: vi.fn() });
    expect(result).toEqual({ kind: "failed", message: "Cancelled." });
    expect(native.createTask).not.toHaveBeenCalled();
  });

  it("uploads under the id the outbox keeps with the file, so a resend after a restart is the same upload", async () => {
    native.createTask.mockReturnValue({
      uploadAsync: async () => ({
        status: 200,
        body: JSON.stringify({
          id: "22222222-2222-4222-8222-222222222222",
          status: "complete",
          attachment: {
            name: "picked.txt",
            path: "/home/agent/uploads/x/picked.txt",
            mime: "text/plain",
            size: 4,
          },
        }),
      }),
    });
    const result = await uploadAttachment(file, {
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      uploadId: "22222222-2222-4222-8222-222222222222",
    });
    expect(native.createTask.mock.calls[0]![0]).toContain("22222222-2222-4222-8222-222222222222");
    expect(result.kind).toBe("complete");
  });

  it("stops at once when the server refuses this build, and sends no bytes after", async () => {
    native.createTask.mockReturnValue({
      uploadAsync: async () => ({
        status: 426,
        body: JSON.stringify({ error: "refused" }),
        // A native transfer reports header names in whatever case it likes.
        headers: { "X-OpenBot-Mobile-Api": String(MOBILE_API_VERSION + 1) },
      }),
    });
    const options = { signal: new AbortController().signal, onProgress: vi.fn() };
    try {
      const refused = await uploadAttachment(file, options);
      expect(refused).toEqual({
        kind: "failed",
        message: "This build is older than your open-bot server. Install the latest build.",
      });
      // Sent once, never again: sending it again can't help.
      expect(native.createTask).toHaveBeenCalledTimes(1);
      expect(versionMismatch()).toEqual({
        app: MOBILE_API_VERSION,
        server: MOBILE_API_VERSION + 1,
      });
      expect(await uploadAttachment(file, options)).toEqual(refused);
      expect(native.createTask).toHaveBeenCalledTimes(1);
    } finally {
      // The state is the app's one: leave it as the other tests found it.
      await checkVersionAgain(async () => new Response("{}", { status: 200 }));
    }
  });
});
