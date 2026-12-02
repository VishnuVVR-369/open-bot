import {
  MOBILE_API_HEADER,
  MOBILE_API_VERSION,
  type MessageView,
  type SendMessageInput,
  type UploadAnswer,
} from "@open-bot/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({
  values: new Map<string, string>(),
  ids: 0,
  /** While set, writes wait for it, as a slow disk would. */
  hold: null as Promise<void> | null,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => disk.values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      if (disk.hold) await disk.hold;
      disk.values.set(key, value);
    },
    removeItem: async (key: string) => void disk.values.delete(key),
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++disk.ids}` }));
vi.mock("../../../lib/outbox-files", () => ({
  keepOutboxFile: async (clientId: string, index: number) => `kept/${clientId}/${index}`,
  removeOutboxFiles: () => {},
  removeAllOutboxFiles: () => {},
  pruneOutboxFiles: () => {},
}));

type Outbox = typeof import("../../../lib/outbox");
type Sender = typeof import("./sender");

/** A promise the test settles. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const saved = (input: SendMessageInput): MessageView => ({
  id: `m-${input.clientId}`,
  clientId: input.clientId,
  role: "user",
  text: input.text,
  attachments: input.attachments,
  mentions: input.mentions,
  steeredRunId: null,
  redoOfRunId: null,
  createdAt: new Date().toISOString(),
});
const offlineError = () => new TypeError("Network request failed");
const refusal = (status: number, code: string, message: string, defined = true) =>
  Object.assign(new Error(message), { status, code, defined });

let outbox: Outbox;
let sender: ReturnType<Sender["createOutboxSender"]>;
let online = true;
const sends: {
  input: SendMessageInput;
  signal: AbortSignal;
  answer: ReturnType<typeof later<MessageView>>;
}[] = [];
const deps = {
  send: vi.fn((input: SendMessageInput, signal: AbortSignal) => {
    const answer = later<MessageView>();
    sends.push({ input, signal, answer });
    return answer.promise;
  }),
  upload: vi.fn<(file: unknown, signal: AbortSignal) => Promise<UploadAnswer>>(),
  online: vi.fn(async () => online),
  now: () => Date.now(),
  delivered: vi.fn(),
  signedOut: vi.fn(),
  fileKept: vi.fn((_uri: string) => true),
};
/** Let every settled promise run its continuations. */
const flush = () => vi.advanceTimersByTimeAsync(0);
const write = (chatId: string, text: string, extra: object = {}) =>
  outbox.enqueueMessage({
    userId: "u1",
    chatId,
    text,
    mentions: [],
    attachments: [],
    files: [],
    ...extra,
  });
const texts = () => outbox.getOutbox().items.map((item) => item.text);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
  vi.resetModules();
  vi.clearAllMocks();
  disk.values.clear();
  disk.ids = 0;
  disk.hold = null;
  sends.length = 0;
  online = true;
  outbox = await import("../../../lib/outbox");
  await outbox.outboxLoaded();
  const { createOutboxSender } = (await import("./sender")) as Sender;
  sender = createOutboxSender(deps);
});
afterEach(() => {
  sender.dispose();
  vi.useRealTimers();
});

describe("the outbox sender", () => {
  it("sends each chat strictly in order, one at a time, while chats go side by side", async () => {
    await write("a", "a1");
    await write("a", "a2");
    await write("b", "b1");
    await sender.start("u1");
    await flush();
    // One send per chat at once.
    expect(sends.map((send) => send.input.text)).toEqual(["a1", "b1"]);
    sends[1]!.answer.resolve(saved(sends[1]!.input));
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["a1", "b1"]);
    sends[0]!.answer.resolve(saved(sends[0]!.input));
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["a1", "b1", "a2"]);
    sends[2]!.answer.resolve(saved(sends[2]!.input));
    await flush();
    expect(texts()).toEqual([]);
    expect(outbox.getOutbox().delivered.a!.map((message) => message.text)).toEqual(["a1", "a2"]);
    expect(deps.delivered).toHaveBeenCalledTimes(3);
  });

  it("sends nothing offline, then everything in order once back", async () => {
    online = false;
    await write("a", "one");
    await write("a", "two");
    await sender.start("u1");
    await flush();
    expect(deps.send).not.toHaveBeenCalled();
    // Still editable: nothing was tried.
    expect(outbox.getOutbox().items.every((item) => !item.attempted)).toBe(true);
    online = true;
    sender.wake();
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["one"]);
    sends[0]!.answer.resolve(saved(sends[0]!.input));
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["one", "two"]);
  });

  it("sends a message written while signed in at once", async () => {
    await sender.start("u1");
    await write("a", "hello");
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["hello"]);
  });

  it("resends with the same client id after no answer, backing off, until the server has it", async () => {
    await write("a", "one");
    await write("a", "two");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(offlineError());
    await flush();
    expect(outbox.getOutbox().items[0]).toMatchObject({ attempts: 1, attempted: true });
    // Two seconds, then four: and the message after it waits.
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sends).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends).toHaveLength(2);
    sends[1]!.answer.reject(refusal(503, "SERVICE_UNAVAILABLE", "Restarting"));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(sends).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends.map((send) => send.input.clientId)).toEqual(["id-1", "id-1", "id-1"]);
    sends[2]!.answer.resolve(saved(sends[2]!.input));
    await flush();
    expect(sends[3]!.input.text).toBe("two");
  });

  it("gives up waiting for an answer after the timeout, and tries again", async () => {
    await write("a", "slow");
    await sender.start("u1");
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sends[0]!.signal.aborted).toBe(true);
    sends[0]!.answer.reject(new DOMException("Aborted", "AbortError"));
    await flush();
    expect(outbox.getOutbox().items[0]).toMatchObject({ attempts: 1, failed: false });
  });

  it("tries a backed-off message at once when the phone comes back online", async () => {
    await write("a", "one");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(offlineError());
    await flush();
    sender.wake();
    await flush();
    expect(sends).toHaveLength(2);
  });

  it("stops at a refusal: Retry and Delete, and later messages in that chat wait for it", async () => {
    await write("a", "bad");
    await write("a", "after");
    await write("b", "elsewhere");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(400, "BAD_REQUEST", "Write a message first."));
    sends[1]!.answer.resolve(saved(sends[1]!.input));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sends.map((send) => send.input.text)).toEqual(["bad", "elsewhere"]);
    expect(outbox.getOutbox().items).toMatchObject([
      { text: "bad", failed: true, error: "Write a message first." },
      { text: "after", failed: false, attempted: false },
    ]);
    // Deleting the refused one lets the next go.
    expect(outbox.deleteMessage(outbox.getOutbox().items[0]!.clientId)).toBe(true);
    await flush();
    expect(sends.at(-1)!.input.text).toBe("after");
  });

  it("sends a refused message again on Retry, with the same client id", async () => {
    await write("a", "bad");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(403, "FORBIDDEN", "Not yours."));
    await flush();
    outbox.retryMessage("id-1");
    await flush();
    expect(sends.map((send) => send.input.clientId)).toEqual(["id-1", "id-1"]);
  });

  it("refuses every message for a chat that's gone or archived", async () => {
    await write("a", "one");
    await write("a", "two");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(404, "NOT_FOUND", "That chat is archived."));
    await flush();
    expect(outbox.getOutbox().items).toMatchObject([
      { failed: true, error: "That chat is archived." },
      { failed: true, error: "That chat is archived." },
    ]);
    expect(sends).toHaveLength(1);
  });

  it("offers only Delete for a chat that's gone, and deletes all its refused messages at once", async () => {
    await write("a", "one");
    await write("a", "two");
    await write("b", "elsewhere");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(404, "NOT_FOUND", "That chat is archived."));
    await flush();
    expect(outbox.getOutbox().items.map((item) => item.chatGone)).toEqual([true, true, false]);
    expect(outbox.deleteRefused("a")).toBe(2);
    expect(texts()).toEqual(["elsewhere"]);
  });

  it("marks a message as sent on disk before it leaves the phone", async () => {
    let onDisk: unknown;
    deps.send.mockImplementationOnce((input, signal) => {
      onDisk = JSON.parse(disk.values.get(outbox.OUTBOX_KEY)!);
      const answer = later<MessageView>();
      sends.push({ input, signal, answer });
      return answer.promise;
    });
    await write("a", "one");
    await sender.start("u1");
    await flush();
    expect(sends).toHaveLength(1);
    expect(JSON.stringify(onDisk)).toContain('"attempted":true');
  });

  it("drops a message the server has under its id already, and goes on with the chat", async () => {
    await write("a", "changed after it went out");
    await write("a", "next");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(409, "CONFLICT", "That id was already used."));
    await flush();
    expect(deps.delivered).toHaveBeenCalledWith("a", true);
    expect(texts()).toEqual(["next"]);
    expect(sends.at(-1)!.input.text).toBe("next");
  });

  it("signs out on a 401, without dropping or failing the message", async () => {
    await write("a", "one");
    await sender.start("u1");
    await flush();
    sends[0]!.answer.reject(refusal(401, "UNAUTHORIZED", "Sign in first."));
    await flush();
    expect(deps.signedOut).toHaveBeenCalledOnce();
    expect(outbox.getOutbox().items[0]).toMatchObject({ failed: false });
    expect(outbox.getOutbox().sending.size).toBe(0);
  });

  it("stops every chat and signs out once when several sends answer 401", async () => {
    await write("a", "one");
    await write("b", "two");
    await sender.start("u1");
    await flush();
    expect(sends).toHaveLength(2);
    sends[0]!.answer.reject(refusal(401, "UNAUTHORIZED", "Sign in first."));
    await flush();
    sends[1]!.answer.reject(refusal(401, "UNAUTHORIZED", "Sign in first."));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.signedOut).toHaveBeenCalledOnce();
    expect(sends).toHaveLength(2);
    expect(texts()).toEqual(["one", "two"]);
    expect(outbox.outboxSenderActive()).toBe(false);
    // Signing back in as the same account sends them, with the same ids.
    await sender.start("u1");
    await flush();
    expect(sends.slice(2).map((send) => send.input.clientId)).toEqual(["id-1", "id-2"]);
  });

  it("doesn't send a message the outbox was cleared under while it was being saved", async () => {
    await write("a", "one");
    let release!: () => void;
    disk.hold = new Promise<void>((done) => (release = done));
    await sender.start("u1");
    await flush();
    // Signing out in Settings clears the outbox while the sent mark is still being written.
    const cleared = outbox.clearOutbox();
    release();
    await cleared;
    await flush();
    expect(sends).toHaveLength(0);
  });

  it("stops a message whose kept file is gone, and keeps it yours to delete", async () => {
    deps.fileKept.mockReturnValue(false);
    await write("a", "see this", {
      files: [{ uri: "file:///photo.jpg", name: "photo.jpg", mime: "image/jpeg", size: 3 }],
    });
    await sender.start("u1");
    await flush();
    expect(deps.upload).not.toHaveBeenCalled();
    expect(sends).toHaveLength(0);
    expect(outbox.getOutbox().items[0]).toMatchObject({
      failed: true,
      attempted: false,
      error: "photo.jpg: It's no longer on the phone. Delete this message and attach it again.",
    });
    deps.fileKept.mockReturnValue(true);
  });

  it("uploads files picked offline first, keeps each once uploaded, then sends them", async () => {
    const picked = (name: string) => ({
      uri: `file:///${name}`,
      name,
      mime: "text/plain",
      size: 1,
    });
    await write("a", "files", { files: [picked("one.txt"), picked("two.txt")] });
    const attachment = (name: string) => ({
      name,
      path: `/up/${name}`,
      mime: "text/plain",
      size: 1,
    });
    deps.upload
      .mockResolvedValueOnce({ kind: "complete", attachment: attachment("one.txt") })
      .mockResolvedValueOnce({
        kind: "failed",
        message: "The upload didn't go through. Check your connection.",
        retryLater: "unreachable",
      });
    await sender.start("u1");
    await flush();
    // The second didn't go: the message waits, with the first remembered.
    expect(deps.send).not.toHaveBeenCalled();
    expect(outbox.getOutbox().items[0]!.files.map((file) => file.attachment?.name ?? null)).toEqual(
      ["one.txt", null],
    );
    deps.upload.mockResolvedValueOnce({ kind: "complete", attachment: attachment("two.txt") });
    await vi.advanceTimersByTimeAsync(2_000);
    // The first isn't uploaded again, and both go with the message.
    expect(deps.upload).toHaveBeenCalledTimes(3);
    expect(sends[0]!.input.attachments).toEqual([attachment("one.txt"), attachment("two.txt")]);
  });

  it("stops at a file the server refuses", async () => {
    await write("a", "big", {
      files: [{ uri: "file:///big", name: "big.bin", mime: "x", size: 1 }],
    });
    deps.upload.mockResolvedValueOnce({ kind: "failed", message: "Files can be up to 40 MB." });
    await sender.start("u1");
    await flush();
    expect(outbox.getOutbox().items[0]).toMatchObject({
      failed: true,
      error: "big.bin: Files can be up to 40 MB.",
    });
  });

  it("sends only the signed-in account's messages, and nothing after sign-out", async () => {
    await write("a", "theirs", { userId: "u2" });
    await sender.start("u1");
    await flush();
    expect(texts()).toEqual([]);
    expect(deps.send).not.toHaveBeenCalled();
    sender.stop();
    await write("a", "mine");
    sender.wake();
    await flush();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("ignores the answer to a send that started before a sign-out", async () => {
    await write("a", "one");
    await sender.start("u1");
    await flush();
    await outbox.clearOutbox();
    sends[0]!.answer.resolve(saved(sends[0]!.input));
    await flush();
    expect(outbox.getOutbox().delivered).toEqual({});
    expect(deps.delivered).not.toHaveBeenCalled();
  });

  it("doesn't send a message deleted while it checked the connection", async () => {
    await write("a", "gone");
    await write("a", "kept");
    const check = later<boolean>();
    deps.online.mockReturnValueOnce(check.promise);
    await sender.start("u1");
    outbox.deleteMessage("id-1");
    check.resolve(true);
    await flush();
    expect(sends.map((send) => send.input.text)).toEqual(["kept"]);
  });

  // The edit starts a check of the connection (offline), and you're back before it answers.
  it("sends the edited words of a message edited before its attempt, waking even mid-check", async () => {
    online = false;
    await write("a", "draft");
    await sender.start("u1");
    await flush();
    outbox.editMessage("id-1", { text: "final", mentions: ["t1"] });
    online = true;
    sender.wake();
    await flush();
    expect(sends[0]!.input).toMatchObject({ text: "final", mentions: ["t1"] });
  });
});

describe("a build the server refuses", () => {
  type VersionCheck = typeof import("../../../lib/version-check");
  let version: VersionCheck;
  let stop: () => void;
  /** What reached the server. */
  let reached: string[];
  /** Whether the server takes this build now. */
  let accepts: boolean;

  /** The server's refusal: its status, with the number it runs. */
  const refusal = () =>
    new Response(JSON.stringify({ error: "refused" }), {
      status: 426,
      headers: { [MOBILE_API_HEADER]: String(MOBILE_API_VERSION + 1) },
    });

  beforeEach(async () => {
    version = (await import("../../../lib/version-check")) as VersionCheck;
    reached = [];
    accepts = false;
    // The app's own send: through its checked fetch, to a server that refuses this build.
    const fetch = version.checked(async (text: string) => {
      reached.push(text);
      return accepts ? new Response("{}", { status: 200 }) : refusal();
    });
    deps.send.mockImplementation(async (input: SendMessageInput) => {
      await fetch(input.text);
      return saved(input);
    });
    const { runWhileAccepted } = (await import("./sender")) as Sender;
    stop = runWhileAccepted(sender, "u1");
  });
  afterEach(() => stop());

  it("keeps every message as it was, and sends nothing more until the two match", async () => {
    await write("a", "one");
    await write("a", "two");
    await flush();
    // The first message found out; the one behind it never left.
    expect(reached).toEqual(["one"]);
    expect(version.versionMismatch()).not.toBeNull();
    const kept = outbox.getOutbox();
    expect(kept.items.map((item) => item.text)).toEqual(["one", "two"]);
    for (const item of kept.items)
      expect(item).toMatchObject({ failed: false, error: null, attempts: 0, nextAttemptAt: 0 });
    expect(kept.sending.size).toBe(0);
    // Not a lost session: it doesn't sign you out.
    expect(deps.signedOut).not.toHaveBeenCalled();
    expect(outbox.outboxSenderActive()).toBe(false);

    // Back online, back in the app, a new message, a long wait: nothing goes.
    sender.wake();
    await write("b", "three");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(reached).toEqual(["one"]);
    expect(texts()).toEqual(["one", "two", "three"]);
    // Saved, so they survive the app being closed while it waits for the update.
    await outbox.outboxSaved();
    expect(outbox.parseOutbox(disk.values.get(outbox.OUTBOX_KEY) ?? null)).toHaveLength(3);

    // The server takes this build now: everything goes, each chat in the order written.
    accepts = true;
    expect(await version.checkVersionAgain(async () => new Response("{}", { status: 200 }))).toBe(
      "matched",
    );
    await flush();
    await flush();
    expect(reached).toEqual(["one", "one", "three", "two"]);
    expect(texts()).toEqual([]);
  });

  it("keeps a message whose file was refused with it", async () => {
    // The upload reads the refusal as the app's own does (`uploadAttachment`), then gives up.
    deps.upload.mockImplementation(async () => {
      try {
        version.noteAnswer(426, String(MOBILE_API_VERSION + 1));
      } catch {
        // The upload's own answer follows.
      }
      return { kind: "failed", message: "This build is older than your open-bot server." };
    });
    const file = { uri: "file:///cache/one.txt", name: "one.txt", mime: "text/plain", size: 3 };
    await write("a", "with a file", { files: [file] });
    await flush();
    expect(deps.upload).toHaveBeenCalledTimes(1);
    expect(reached).toEqual([]);
    expect(outbox.getOutbox().items[0]).toMatchObject({
      failed: false,
      error: null,
      // Its words never left: it is still yours to change.
      attempted: false,
    });
    expect(outbox.getOutbox().sending.size).toBe(0);
    sender.wake();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(deps.upload).toHaveBeenCalledTimes(1);
  });

  it("starts nothing when the server already refuses this build", async () => {
    stop();
    try {
      version.noteAnswer(426, String(MOBILE_API_VERSION + 1));
    } catch {
      // Refused by another request, before anyone signed in.
    }
    await write("a", "one");
    const { runWhileAccepted } = (await import("./sender")) as Sender;
    stop = runWhileAccepted(sender, "u1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reached).toEqual([]);
    expect(outbox.getOutbox().items[0]).toMatchObject({ failed: false, attempted: false });
  });
});
