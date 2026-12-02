import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({
  values: new Map<string, string>(),
  /** Writes in the order they reached storage. */
  writes: [] as (string | null)[],
  /** When set, each write waits for the test to let it through. */
  gate: null as null | (() => Promise<void>),
  files: { keep: vi.fn(), remove: vi.fn(), removeAll: vi.fn(), prune: vi.fn() },
  ids: 0,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => disk.values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      if (disk.gate) await disk.gate();
      disk.values.set(key, value);
      disk.writes.push(value);
    },
    removeItem: async (key: string) => {
      disk.values.delete(key);
      disk.writes.push(null);
    },
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++disk.ids}` }));
vi.mock("./outbox-files", () => ({
  keepOutboxFile: disk.files.keep,
  removeOutboxFiles: disk.files.remove,
  removeAllOutboxFiles: disk.files.removeAll,
  pruneOutboxFiles: disk.files.prune,
}));

type Outbox = typeof import("./outbox");

/** The outbox as a freshly started app sees it. */
async function launch(): Promise<Outbox> {
  vi.resetModules();
  const outbox = await import("./outbox");
  await outbox.outboxLoaded();
  return outbox;
}

const message = (chatId: string, text: string) => ({
  userId: "u1",
  chatId,
  text,
  mentions: [],
  attachments: [],
  files: [],
});
const texts = (outbox: Outbox) => outbox.getOutbox().items.map((item) => item.text);

beforeEach(() => {
  disk.values.clear();
  disk.writes.length = 0;
  disk.gate = null;
  disk.ids = 0;
  vi.clearAllMocks();
  disk.files.keep.mockImplementation(
    async (clientId: string, index: number) => `kept/${clientId}/${index}`,
  );
});

describe("the outbox store", () => {
  it("keeps messages in the order written, through the app being killed and opened again", async () => {
    let outbox = await launch();
    await outbox.enqueueMessage(message("a", "one"));
    await outbox.enqueueMessage(message("b", "two"));
    await outbox.enqueueMessage(message("a", "three"));
    await outbox.outboxSaved();
    outbox = await launch();
    expect(texts(outbox)).toEqual(["one", "two", "three"]);
    expect(outbox.getOutbox().items[0]).toMatchObject({
      clientId: "id-1",
      attempted: false,
      failed: false,
    });
    // Files of messages no longer waiting are tidied away on start.
    expect(disk.files.prune).toHaveBeenLastCalledWith(new Set(["id-1", "id-2", "id-3"]));
  });

  it("writes every change in order, so a slow write never overwrites a newer one", async () => {
    const outbox = await launch();
    const releases: (() => void)[] = [];
    disk.gate = () => new Promise<void>((release) => releases.push(release));
    await outbox.enqueueMessage(message("a", "one"));
    const second = await outbox.enqueueMessage(message("a", "two"));
    outbox.editMessage(second.clientId, { text: "two, edited", mentions: [] });
    // Only the first write has started; the rest wait their turn.
    expect(releases).toHaveLength(1);
    while (releases.length) {
      releases.shift()!();
      await new Promise((done) => setTimeout(done, 0));
    }
    await outbox.outboxSaved();
    expect(disk.writes.map((value) => JSON.parse(value!).items.length)).toEqual([1, 2, 2]);
    expect(JSON.parse(disk.writes.at(-1)!).items[1].text).toBe("two, edited");
  });

  it("starts empty from a saved outbox it can't read, and skips a broken message", async () => {
    disk.values.set("openbot:outbox", "{not json");
    expect(texts(await launch())).toEqual([]);
    disk.values.set("openbot:outbox", JSON.stringify({ version: 99, items: [] }));
    expect(texts(await launch())).toEqual([]);
    let outbox = await launch();
    await outbox.enqueueMessage(message("a", "kept"));
    await outbox.outboxSaved();
    const saved = JSON.parse(disk.values.get("openbot:outbox")!);
    saved.items.push({ clientId: "broken" });
    disk.values.set("openbot:outbox", JSON.stringify(saved));
    outbox = await launch();
    expect(texts(outbox)).toEqual(["kept"]);
  });

  it("refuses more messages than it keeps, and more text than it can save", async () => {
    const outbox = await launch();
    for (let i = 0; i < outbox.MAX_OUTBOX_ITEMS; i += 1)
      await outbox.enqueueMessage(message("a", `m${i}`));
    await expect(outbox.enqueueMessage(message("a", "one more"))).rejects.toThrow(
      /messages are waiting to send already/,
    );
    expect(outbox.getOutbox().items).toHaveLength(outbox.MAX_OUTBOX_ITEMS);

    const roomy = await launch();
    await roomy.clearOutbox();
    await expect(
      roomy.enqueueMessage(message("a", "x".repeat(roomy.MAX_OUTBOX_CHARS))),
    ).rejects.toThrow(/more than the phone can keep/);
    expect(roomy.getOutbox().items).toEqual([]);
  });

  it("copies picked files in before keeping the message, and keeps nothing if one can't be", async () => {
    const outbox = await launch();
    const picked = { uri: "file:///cache/a.pdf", name: "a.pdf", mime: "application/pdf", size: 3 };
    const item = await outbox.enqueueMessage({ ...message("a", "see this"), files: [picked] });
    expect(item.files).toEqual([
      {
        name: "a.pdf",
        mime: "application/pdf",
        size: 3,
        uri: `kept/${item.clientId}/0`,
        uploadId: expect.any(String),
        attachment: null,
      },
    ]);
    disk.files.keep.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      outbox.enqueueMessage({ ...message("a", "again"), files: [picked] }),
    ).rejects.toBeInstanceOf(outbox.OutboxError);
    expect(texts(outbox)).toEqual(["see this"]);
    expect(disk.files.remove).toHaveBeenCalledOnce();
  });

  it("lets a message change or go only until an attempt to send it starts", async () => {
    const outbox = await launch();
    const first = await outbox.enqueueMessage(message("a", "one"));
    const second = await outbox.enqueueMessage(message("a", "two"));
    expect(outbox.editMessage(first.clientId, { text: "uno", mentions: ["t1"] })).toBe(true);
    expect(outbox.beginAttempt(first.clientId)).toMatchObject({ text: "uno" });
    // Being sent (its files first), it goes as it is.
    expect(outbox.editMessage(first.clientId, { text: "changed", mentions: [] })).toBe(false);
    expect(outbox.deleteMessage(first.clientId)).toBe(false);
    outbox.sendStarted(first.clientId);
    // Unanswered, it may be on the server: it still can't change or go.
    outbox.retryLater(first.clientId, 5_000, "Couldn't reach open-bot.");
    expect(outbox.deleteMessage(first.clientId)).toBe(false);
    expect(outbox.getOutbox().items[0]).toMatchObject({ attempts: 1, nextAttemptAt: 5_000 });
    // Refused, it can go (and the server doesn't have it).
    outbox.failMessages([first.clientId], "That chat is archived.");
    expect(outbox.deleteMessage(first.clientId)).toBe(true);
    expect(outbox.deleteMessage(second.clientId)).toBe(true);
    expect(outbox.getOutbox().items).toEqual([]);
    expect(disk.files.remove).toHaveBeenCalledWith(first.clientId);
  });

  it("keeps a message whose file didn't upload yours to change or delete", async () => {
    const outbox = await launch();
    const first = await outbox.enqueueMessage(message("a", "with a file"));
    outbox.beginAttempt(first.clientId);
    // The upload ran out of tries before the message was sent: the server can't have it.
    outbox.retryLater(first.clientId, 5_000, "Couldn't reach open-bot.");
    expect(outbox.editMessage(first.clientId, { text: "changed", mentions: [] })).toBe(true);
    expect(outbox.getOutbox().items[0]).toMatchObject({ text: "changed", attempted: false });
    expect(outbox.deleteMessage(first.clientId)).toBe(true);
  });

  it("moves a sent message to its chat's delivered ones in the same change", async () => {
    const outbox = await launch();
    const item = await outbox.enqueueMessage(message("a", "hi"));
    outbox.beginAttempt(item.clientId);
    const seen: { items: number; delivered: number }[] = [];
    outbox.subscribeOutbox(() => {
      const state = outbox.getOutbox();
      seen.push({ items: state.items.length, delivered: state.delivered.a?.length ?? 0 });
    });
    outbox.messageDelivered(item.clientId, {
      id: "m1",
      clientId: item.clientId,
      role: "user",
      text: "hi",
      attachments: [],
      mentions: [],
      steeredRunId: null,
      redoOfRunId: null,
      createdAt: "2026-11-30T10:00:00.000Z",
    });
    // Never a moment with neither: the chat never flickers.
    expect(seen).toEqual([{ items: 0, delivered: 1 }]);
    expect(outbox.getOutbox().delivered.a![0]).toMatchObject({ id: "m1", clientId: item.clientId });
    expect(outbox.getOutbox().sending.size).toBe(0);
  });

  it("retries a refused message from the start, and wakes backed-off ones", async () => {
    const outbox = await launch();
    const item = await outbox.enqueueMessage(message("a", "hi"));
    outbox.beginAttempt(item.clientId);
    outbox.retryLater(item.clientId, 9_000, null);
    outbox.wakeOutbox();
    expect(outbox.getOutbox().items[0]!.nextAttemptAt).toBe(0);
    outbox.beginAttempt(item.clientId);
    outbox.failMessages([item.clientId], "No.");
    expect(outbox.beginAttempt(item.clientId)).toBeNull();
    expect(outbox.retryMessage(item.clientId)).toBe(true);
    expect(outbox.getOutbox().items[0]).toMatchObject({ failed: false, error: null, attempts: 0 });
  });

  it("forgets everything on sign-out, and another account's messages on sign-in", async () => {
    let outbox = await launch();
    await outbox.enqueueMessage(message("a", "mine"));
    await outbox.enqueueMessage({ ...message("a", "theirs"), userId: "u2" });
    await outbox.keepOnlyUser("u1");
    expect(texts(outbox)).toEqual(["mine"]);
    const before = outbox.outboxGeneration();
    await outbox.clearOutbox();
    expect(outbox.outboxGeneration()).toBe(before + 1);
    expect(outbox.getOutbox().items).toEqual([]);
    expect(disk.files.removeAll).toHaveBeenCalled();
    outbox = await launch();
    expect(texts(outbox)).toEqual([]);
  });

  it("doesn't keep a message whose files were being copied while you signed out", async () => {
    const outbox = await launch();
    let copied!: (uri: string) => void;
    disk.files.keep.mockReturnValueOnce(new Promise((done) => (copied = done)));
    const picked = { uri: "file:///a", name: "a", mime: "text/plain", size: 1 };
    const queued = outbox.enqueueMessage({ ...message("a", "late"), files: [picked] });
    await new Promise((done) => setTimeout(done, 0));
    await outbox.clearOutbox();
    copied("kept/a");
    await expect(queued).rejects.toThrow("You signed out.");
    expect(outbox.getOutbox().items).toEqual([]);
  });
});
