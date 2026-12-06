import { EventEmitter } from "node:events";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import { teammates, chatMembers, chats, messageDispatches, messages, runs } from "@open-bot/db";
import type { Context } from "../context";
import { MemoryService } from "@open-bot/memory";
import { SessionRegistry } from "./registry";
import { RunExecutor } from "./executor";
import type { RunSession } from "./session";
import type { RunLane } from "@open-bot/domain";
import { insertRun } from "./queue";
import { answerBack } from "./answer-back";
import { allowRunsIn, refuseRunsIn } from "../testing/refuse-runs";

const url = testDatabaseServer();
const dailyId = crypto.randomUUID();

/** Delivering messages exactly once, however often (and however concurrently) it's attempted. */
describe.skipIf(!url)("message dispatch with Postgres", () => {
  const database = testDatabase(url);
  const { pool, db } = database;
  const ctx = {
    db,
    pool,
    events: new EventEmitter(),
    // No run starts executing: these tests only look at what's queued.
    env: { MAX_CONCURRENT_RUNS: 0 },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as Context;
  const sessions = new SessionRegistry();
  // Dispatching only uses the database and the running sessions.
  const memory = new MemoryService(db);
  const unused = [{}, {}, {}, {}, {}, {}, { store: memory }];
  const executor = new RunExecutor(
    ...([ctx, sessions, ...unused] as unknown as ConstructorParameters<typeof RunExecutor>),
  );

  beforeAll(async () => {
    await database.create();
  });
  beforeEach(async () => {
    await pool.query("truncate teammates, chats restart identity cascade");
    for (const session of sessions.all()) sessions.remove(session.run.id);
  });
  afterAll(async () => {
    await database.drop();
  });

  async function addTeammate(name: string) {
    const [row] = await db
      .insert(teammates)
      .values({ name, slug: name.toLowerCase(), role: "assistant", color: "#4f46e5" })
      .returning();
    return row!;
  }

  async function directChat() {
    const teammate = await addTeammate("Rex");
    const [chat] = await db
      .insert(chats)
      .values({ kind: "direct", title: teammate.name, teammateId: teammate.id })
      .returning();
    return { teammate, chat: chat! };
  }

  async function message(chatId: string, values: Partial<typeof messages.$inferInsert> = {}) {
    const [row] = await db
      .insert(messages)
      .values({ chatId, role: "user", text: "Book the flight", ...values })
      .returning();
    return row!;
  }

  async function runsFor(messageId: string) {
    return db.select().from(runs).where(eq(runs.messageId, messageId));
  }

  async function dispatchRows(messageId: string) {
    return db.select().from(messageDispatches).where(eq(messageDispatches.messageId, messageId));
  }

  /** A teammate's running turn that the next message can join. */
  function runningSession(
    chatId: string,
    teammateId: string,
    steers: boolean,
    lane: RunLane = "chat",
  ) {
    const runId = crypto.randomUUID();
    const steer = vi.fn(async () => steers);
    sessions.add({
      run: { id: runId, lane },
      chat: { id: chatId },
      teammate: { id: teammateId },
      steer,
    } as unknown as RunSession);
    return { runId, steer };
  }

  it("starts one run however many times a message is dispatched, even at once", async () => {
    const { chat, teammate } = await directChat();
    const sent = await message(chat.id);
    await Promise.all([
      executor.dispatchMessage(sent.id),
      executor.dispatchMessage(sent.id),
      executor.dispatchMessage(sent.id),
    ]);
    await executor.dispatchMessage(sent.id);

    const queued = await runsFor(sent.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ teammateId: teammate.id, trigger: "user", status: "queued" });
    const rows = await dispatchRows(sent.id);
    expect(rows).toEqual([
      expect.objectContaining({
        teammateId: teammate.id,
        kind: "run",
        status: "done",
        runId: queued[0]!.id,
      }),
    ]);
    const [after] = await db.select().from(messages).where(eq(messages.id, sent.id));
    expect(after!.dispatchStatus).toBe("dispatched");
  });

  it("delivers a message that was saved but never dispatched, like after a crash", async () => {
    const { chat } = await directChat();
    const sent = await message(chat.id, { createdAt: new Date(Date.now() - 60_000) });
    // Ages are explicit, well clear of each cutoff: the reconciler compares with a strict `<`.
    const fresh = await message(chat.id, {
      text: "Just sent",
      createdAt: new Date(Date.now() - 5_000),
    });

    await executor.reconcileDispatches();

    expect(await runsFor(sent.id)).toHaveLength(1);
    // Still inside its grace period: the web app's own dispatch call is probably on its way.
    expect(await runsFor(fresh.id)).toHaveLength(0);
    await executor.reconcileDispatches(0);
    expect(await runsFor(fresh.id)).toHaveLength(1);
    expect(await runsFor(sent.id)).toHaveLength(1);
  });

  it("gives each mentioned teammate in a group one run", async () => {
    const [ada, bo] = [await addTeammate("Ada"), await addTeammate("Bo")];
    const [group] = await db
      .insert(chats)
      .values({ kind: "group", title: "Team", position: 0 })
      .returning();
    await db.insert(chatMembers).values([
      { chatId: group!.id, teammateId: ada.id },
      { chatId: group!.id, teammateId: bo.id },
    ]);
    const sent = await message(group!.id, { mentions: [ada.id, bo.id] });
    await Promise.all([executor.dispatchMessage(sent.id), executor.dispatchMessage(sent.id)]);

    const queued = await runsFor(sent.id);
    expect(queued.map((run) => run.teammateId).sort()).toEqual([ada.id, bo.id].sort());
  });

  it("joins a running turn once, without starting a run", async () => {
    const { chat, teammate } = await directChat();
    const { runId, steer } = runningSession(chat.id, teammate.id, true);
    const sent = await message(chat.id);
    await executor.dispatchMessage(sent.id);
    await executor.dispatchMessage(sent.id);

    expect(steer).toHaveBeenCalledTimes(1);
    expect(await runsFor(sent.id)).toHaveLength(0);
    expect(await dispatchRows(sent.id)).toEqual([
      expect.objectContaining({ kind: "steer", status: "done", runId }),
    ]);
    const [after] = await db.select().from(messages).where(eq(messages.id, sent.id));
    expect(after!.steeredRunId).toBe(runId);
  });

  it("keeps a message's via ChatGPT mark in the turn it joins", async () => {
    const { chat, teammate } = await directChat();
    const { steer } = runningSession(chat.id, teammate.id, true);
    const sent = await message(chat.id, { via: "chatgpt" });
    await executor.dispatchMessage(sent.id);

    expect(steer).toHaveBeenCalledWith(
      sent.id,
      sent.text,
      expect.objectContaining({ text: sent.text, variant: "message", via: "chatgpt" }),
    );
  });

  it("starts a run when the running turn refuses the message", async () => {
    const { chat, teammate } = await directChat();
    runningSession(chat.id, teammate.id, false);
    const sent = await message(chat.id);
    await executor.dispatchMessage(sent.id);

    expect(await runsFor(sent.id)).toHaveLength(1);
    expect(await dispatchRows(sent.id)).toEqual([
      expect.objectContaining({ kind: "run", status: "done" }),
    ]);
  });

  it("saves a refused steer's run on the next dispatch when it couldn't be saved at first", async () => {
    const { chat, teammate } = await directChat();
    const { steer } = runningSession(chat.id, teammate.id, false);
    // Old enough for the reconciler below, whatever the clocks.
    const sent = await message(chat.id, { createdAt: new Date(Date.now() - 60_000) });
    await refuseRunsIn(pool);
    try {
      await expect(executor.dispatchMessage(sent.id)).rejects.toThrow(
        /Failed query: insert into "runs"/,
      );
    } finally {
      await allowRunsIn(pool);
    }
    expect(await runsFor(sent.id)).toHaveLength(0);
    expect(await dispatchRows(sent.id)).toEqual([
      expect.objectContaining({ kind: "steer", status: "failed" }),
    ]);
    const [waiting] = await db.select().from(messages).where(eq(messages.id, sent.id));
    expect(waiting!.dispatchStatus).toBe("pending");

    // Retried while the turn still runs (a retried send), then again by the reconciler.
    await executor.dispatchMessage(sent.id);
    await executor.reconcileDispatches(0);
    expect(steer).toHaveBeenCalledTimes(1);
    const queued = await runsFor(sent.id);
    expect(queued).toHaveLength(1);
    expect(await dispatchRows(sent.id)).toEqual([
      expect.objectContaining({ kind: "run", status: "done", runId: queued[0]!.id }),
    ]);
    const [after] = await db.select().from(messages).where(eq(messages.id, sent.id));
    expect(after!.dispatchStatus).toBe("dispatched");
  });

  it("saves a refused steer's run at startup when no dispatch came back for it", async () => {
    const { chat, teammate } = await directChat();
    const sent = await message(chat.id);
    await db
      .insert(messageDispatches)
      .values({ messageId: sent.id, teammateId: teammate.id, kind: "steer", status: "failed" });
    await executor.recoverSteers();
    expect(await runsFor(sent.id)).toHaveLength(1);
  });

  it("turns a steer the restart interrupted into a run, once", async () => {
    const { chat, teammate } = await directChat();
    const sent = await message(chat.id, { dispatchStatus: "dispatched" });
    await db
      .insert(messageDispatches)
      .values({ messageId: sent.id, teammateId: teammate.id, kind: "steer", status: "sending" });

    await executor.recoverSteers();
    await executor.recoverSteers();

    expect(await runsFor(sent.id)).toHaveLength(1);
    const [row] = await db
      .select()
      .from(messageDispatches)
      .where(
        and(
          eq(messageDispatches.messageId, sent.id),
          eq(messageDispatches.teammateId, teammate.id),
        ),
      );
    expect(row).toMatchObject({ kind: "run", status: "done" });
  });

  it("refuses a second run for the same message and teammate at the database", async () => {
    const { chat, teammate } = await directChat();
    const sent = await message(chat.id);
    const values = {
      chatId: chat.id,
      teammateId: teammate.id,
      trigger: "user" as const,
      prompt: sent.text,
      messageId: sent.id,
    };
    await db.insert(runs).values(values);
    await expect(db.insert(runs).values(values)).rejects.toThrow();
  });

  it("recovers a redo's lesson before dispatch, without duplicating or restoring it on retries", async () => {
    const { chat, teammate } = await directChat();
    const [source] = await db
      .insert(runs)
      .values({
        chatId: chat.id,
        teammateId: teammate.id,
        trigger: "user",
        prompt: "Original request",
        status: "completed",
      })
      .returning();
    const sent = await message(chat.id, {
      text: "Include sources",
      redoOfRunId: source!.id,
      feedbackRequest: { text: "Include sources", remember: true },
      createdAt: new Date(0),
    });
    // The app accepted the redo, but its first attempt to save the lesson was interrupted.
    const save = vi.spyOn(memory, "save").mockRejectedValueOnce(new Error("interrupted"));
    await expect(executor.dispatchMessage(sent.id)).rejects.toThrow("interrupted");
    expect(await runsFor(sent.id)).toHaveLength(0);
    expect(
      (await db.select().from(messages).where(eq(messages.id, sent.id)))[0]!.dispatchStatus,
    ).toBe("pending");
    save.mockRestore();

    await executor.reconcileDispatches(0);
    await Promise.all([executor.dispatchMessage(sent.id), executor.dispatchMessage(sent.id)]);
    expect(await runsFor(sent.id)).toHaveLength(1);
    const lessons = await memory.list({ teammateId: teammate.id }, { kind: "user" });
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ kind: "lesson", content: "Include sources", revision: 1 });

    await memory.forget(
      { id: lessons[0]!.id, expectedRevision: lessons[0]!.revision },
      { kind: "user" },
    );
    await executor.dispatchMessage(sent.id);
    expect(await memory.list({ teammateId: teammate.id }, { kind: "user" })).toHaveLength(0);
  });
  it("never steers a message into a run working in another lane of the chat", async () => {
    const { chat, teammate } = await directChat();
    const automation = runningSession(chat.id, teammate.id, true, `schedule:${dailyId}`);
    const sent = await message(chat.id);
    await executor.dispatchMessage(sent.id);

    expect(automation.steer).not.toHaveBeenCalled();
    const queued = await runsFor(sent.id);
    expect(queued).toEqual([expect.objectContaining({ lane: "chat", status: "queued" })]);
  });

  it("starts one run at a time in each lane of a chat, and the lanes side by side", async () => {
    const { chat, teammate } = await directChat();
    const queue = (lane: RunLane, status: "queued" | "running" = "queued") =>
      db
        .insert(runs)
        .values({
          chatId: chat.id,
          teammateId: teammate.id,
          trigger: "user",
          prompt: "Go",
          lane,
          status,
        })
        .returning({ id: runs.id })
        .then(([row]) => row!.id);
    await queue("chat", "running");
    const waiting = await queue("chat");
    const automation = await queue(`schedule:${dailyId}`);
    const started: string[] = [];
    // Look only at which runs get claimed: none really executes here.
    vi.spyOn(
      executor as unknown as { start: (id: string) => Promise<void> },
      "start",
    ).mockImplementation(async (id) => void started.push(id));
    (ctx.env as { MAX_CONCURRENT_RUNS: number }).MAX_CONCURRENT_RUNS = 5;
    try {
      await (executor as unknown as { fill: () => Promise<void> }).fill();
    } finally {
      (ctx.env as { MAX_CONCURRENT_RUNS: number }).MAX_CONCURRENT_RUNS = 0;
      vi.restoreAllMocks();
    }
    expect(started).toEqual([automation]);
    const [still] = await db.select().from(runs).where(eq(runs.id, waiting));
    expect(still!.status).toBe("queued");
  });

  it("queues a continuation in its parent's lane, but only for the same teammate and chat", async () => {
    const { chat, teammate } = await directChat();
    const other = await addTeammate("Ada");
    const teammateId = teammate.id;
    const base = { chatId: chat.id, teammateId, trigger: "user" as const, prompt: "Go" };
    const parent = await insertRun(db, { ...base, lane: `schedule:${dailyId}` });
    const laneOf = async (id: string) =>
      (await db.select({ lane: runs.lane }).from(runs).where(eq(runs.id, id)))[0]!.lane;

    expect(await laneOf(parent)).toBe(`schedule:${dailyId}`);
    expect(await laneOf(await insertRun(db, { ...base, parentRunId: parent }))).toBe(
      `schedule:${dailyId}`,
    );
    // Another teammate answering in the same chat works in the conversation.
    expect(
      await laneOf(await insertRun(db, { ...base, teammateId: other.id, parentRunId: parent })),
    ).toBe("chat");
    expect(await laneOf(await insertRun(db, { ...base, parentRunId: parent, lane: "chat" }))).toBe(
      "chat",
    );
    expect(await laneOf(await insertRun(db, base))).toBe("chat");
  });

  it("sends an answer back to the lane the question was asked from", async () => {
    const { teammate, chat } = await directChat();
    const other = await addTeammate("Bea");
    const [otherChat] = await db
      .insert(chats)
      .values({ kind: "direct", title: other.name, teammateId: other.id })
      .returning();
    // Rex's routine asks Bea; Bea's run is in her own chat, so its lane says nothing about Rex's.
    const teammateId = teammate.id;
    const asked = await insertRun(db, {
      chatId: chat.id,
      teammateId,
      trigger: "user",
      prompt: "Brief me",
      lane: `schedule:${dailyId}`,
    });
    const question = await insertRun(db, {
      chatId: otherChat!.id,
      teammateId: other.id,
      trigger: "question",
      prompt: "When is the launch?",
      parentRunId: asked,
    });
    await answerBack(
      ctx,
      { id: question, parentRunId: asked },
      { name: "Bea" },
      "completed",
      "Tuesday",
    );
    const [answer] = await db.select().from(runs).where(eq(runs.parentRunId, question));
    expect(answer).toMatchObject({
      chatId: chat.id,
      trigger: "answer",
      lane: `schedule:${dailyId}`,
      prompt: "[Bea answered your question:]\nTuesday",
    });
  });
  it("cancels queued work in one lane without stopping another lane", async () => {
    const { chat, teammate } = await directChat();
    const base = {
      chatId: chat.id,
      teammateId: teammate.id,
      trigger: "user" as const,
      prompt: "Go",
    };
    const cancelledId = await insertRun(db, { ...base, lane: `schedule:${dailyId}` });
    const conversationId = await insertRun(db, { ...base, lane: "chat" });
    await db.update(runs).set({ cancelRequestedAt: new Date() }).where(eq(runs.id, cancelledId));
    await executor.processCancellations();
    const [cancelled] = await db.select().from(runs).where(eq(runs.id, cancelledId));
    const [conversation] = await db.select().from(runs).where(eq(runs.id, conversationId));
    expect(cancelled).toMatchObject({ status: "interrupted", completedAt: expect.any(Date) });
    expect(conversation!.status).toBe("queued");
  });
});
