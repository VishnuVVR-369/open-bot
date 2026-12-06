import { randomUUID } from "node:crypto";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpCaller } from "@/test/mcp";
import { workerStandIn } from "@/test/worker-stand-in";
import type { DecidedFacts, SentFacts, StoppedFacts } from "./tools/delegation";
import { requestClientId } from "./tools/delegation";

const url = testDatabaseServer();

const id = () => randomUUID();
const ids = {
  scout: id(),
  sage: id(),
  wren: id(),
  scoutChat: id(),
  sageChat: id(),
  group: id(),
  running: id(),
  done: id(),
  asking: id(),
  approval: id(),
  decided: id(),
};

/**
 * The tools ChatGPT acts with, over MCP as it speaks it, against a stand-in worker that keeps the
 * real one's rules the tools depend on (`@/test/worker-stand-in`).
 */
describe.skipIf(!url)("open-bot's MCP write tools", () => {
  const database = testDatabase(url);
  let s: typeof import("@open-bot/db");
  let tool: Awaited<ReturnType<typeof mcpCaller>>["tool"];
  const worker = workerStandIn(database, ids.scout);
  const { sent, refusals, mainChatOf } = worker;

  beforeAll(async () => {
    await database.create();
    const workerUrl = await worker.start();
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("BETTER_AUTH_URL", "https://openbot.test");
    vi.stubEnv("WORKER_URL", workerUrl);
    vi.stubEnv("WORKER_SECRET", "write-tools-test-secret");
    s = await import("@open-bot/db");
    const db = database.db;
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await db.insert(s.settings).values({ id: 1, timezone: "Europe/Berlin" }).onConflictDoNothing();
    await db.insert(s.teammates).values([
      {
        id: ids.scout,
        name: "Scout",
        slug: "scout",
        role: "Researcher",
        color: "#3b82f6",
        isLead: true,
        position: 0,
      },
      { id: ids.sage, name: "Sage", slug: "sage", role: "Writer", color: "#22c55e", position: 1 },
      // Wren's only chat was archived: it has no main chat yet.
      { id: ids.wren, name: "Wren", slug: "wren", role: "Planner", color: "#f97316", position: 2 },
    ]);
    await db.insert(s.chats).values([
      { id: ids.scoutChat, kind: "direct", title: "Scout", main: true, teammateId: ids.scout },
      { id: ids.sageChat, kind: "direct", title: "Sage", main: true, teammateId: ids.sage },
      { id: ids.group, kind: "group", title: "Trip planning", position: 0 },
    ]);
    await db.insert(s.chatMembers).values([
      { chatId: ids.group, teammateId: ids.scout },
      { chatId: ids.group, teammateId: ids.sage },
    ]);
    const run = (runId: string, extra: Record<string, unknown>) => ({
      id: runId,
      chatId: ids.sageChat,
      teammateId: ids.sage,
      trigger: "user" as const,
      prompt: "Draft the newsletter",
      ...extra,
    });
    await db.insert(s.runs).values([
      run(ids.running, { status: "running", createdAt: ago(5), startedAt: ago(4) }),
      run(ids.done, {
        status: "completed",
        createdAt: ago(60),
        startedAt: ago(59),
        completedAt: ago(50),
        finalText: "Done.",
      }),
      run(ids.asking, {
        chatId: ids.group,
        prompt: "Which hotel?",
        status: "completed",
        createdAt: ago(30),
        completedAt: ago(29),
        finalText: "Should I book the one near the river?",
      }),
    ]);
    await db.insert(s.approvals).values([
      {
        id: ids.approval,
        runId: ids.running,
        teammateId: ids.sage,
        chatId: ids.sageChat,
        kind: "action",
        title: "Send the newsletter to 200 people",
        itemId: "approval",
      },
      {
        id: ids.decided,
        runId: ids.running,
        teammateId: ids.sage,
        chatId: ids.sageChat,
        kind: "action",
        title: "Delete the old drafts",
        itemId: "approval-2",
        status: "denied",
        decidedAt: ago(1),
      },
    ]);
    const { registerOpenBotTools } = await import("./tools");
    ({ tool } = await mcpCaller(registerOpenBotTools));
  });

  beforeEach(() => worker.reset());

  afterAll(async () => {
    await worker.stop();
    const { pool } = await import("@/lib/server/db");
    await pool.end();
    await database.drop();
    vi.unstubAllEnvs();
  });

  const messagesFrom = (clientId: string) =>
    database.db.select().from(s.messages).where(eq(s.messages.clientId, clientId));

  it("delegate: sends the brief to the teammate's main chat as the owner's, via ChatGPT, once per requestId", async () => {
    const args = { teammate: "sage", brief: "Write the June newsletter.", requestId: "req-1" };
    const first = await tool<SentFacts>("delegate", args);
    expect(first.isError).toBeFalsy();
    const clientId = requestClientId("delegate", "req-1");
    expect(sent).toEqual([
      {
        path: `/internal/chats/${ids.sageChat}/messages`,
        body: expect.objectContaining({
          clientId,
          text: "Write the June newsletter.",
          mentions: [],
          attachments: [],
          via: "chatgpt",
        }),
      },
    ]);
    const [message] = await messagesFrom(clientId);
    const [run] = await database.db.select().from(s.runs).where(eq(s.runs.messageId, message!.id));
    expect(first.structuredContent).toEqual({
      runId: run!.id,
      joinedRun: false,
      teammate: { id: ids.sage, name: "Sage" },
      routedByLead: false,
      chat: { id: ids.sageChat, name: "their main chat" },
      url: `https://openbot.test/chats/${ids.sageChat}`,
    });
    expect(first.content[0]!.text).toBe(`Sent to Sage. Run id ${run!.id}.`);

    // ChatGPT retries: the same message, the same run.
    const again = await tool<SentFacts>("delegate", args);
    expect(again.structuredContent.runId).toBe(run!.id);
    expect(await messagesFrom(clientId)).toHaveLength(1);
    // The same requestId with other words is refused, not sent.
    const reused = await tool("delegate", { ...args, brief: "Something else." });
    expect(reused.isError).toBe(true);
    expect(reused.content[0]!.text).toContain(
      "That requestId was already used for different words.",
    );
  });

  it("delegate: with no teammate named, the lead gets it to hand on", async () => {
    const result = await tool<SentFacts>("delegate", {
      brief: "Plan my week.",
      requestId: "req-lead",
    });
    expect(result.structuredContent).toMatchObject({
      teammate: { id: ids.scout, name: "Scout" },
      routedByLead: true,
      chat: { id: ids.scoutChat },
    });
    expect(result.content[0]!.text).toMatch(
      /^Sent to Scout, the lead, to do or hand to the teammate who fits\. Run id [0-9a-f-]{36}\.$/,
    );
  });

  it("delegate: a teammate without an open chat gets its main chat first", async () => {
    const result = await tool<SentFacts>("delegate", {
      teammate: "Wren",
      brief: "Plan the move.",
      requestId: "req-wren",
    });
    expect(result.isError).toBeFalsy();
    expect(sent.map((entry) => entry.path)).toEqual([
      "/internal/chats/main",
      `/internal/chats/${result.structuredContent.chat.id}/messages`,
    ]);
    expect(sent[0]!.body).toEqual({ teammateId: ids.wren });
  });

  it("delegate: a retry while the first call still runs makes one main chat and sends once", async () => {
    // Wren has no open chat: both calls ask for its main chat.
    await database.db
      .update(s.chats)
      .set({ archivedAt: new Date(), main: false })
      .where(eq(s.chats.teammateId, ids.wren));
    const release = worker.hold(["/internal/chats/main", "/internal/chats/direct"]);
    const asking = () => sent.filter((entry) => worker.isHeld(entry.path)).length;
    const args = { teammate: "Wren", brief: "Book the movers.", requestId: "req-race" };
    const first = tool<SentFacts>("delegate", args);
    await vi.waitFor(() => expect(asking()).toBe(1));
    // ChatGPT gave up waiting and calls again, while the first still waits on its chat.
    const retry = tool<SentFacts>("delegate", args);
    await vi.waitFor(() => expect(asking()).toBe(2));
    release();
    const results = await Promise.all([first, retry]);

    for (const result of results) expect(result.isError, result.content[0]!.text).toBeFalsy();
    expect(results[1]!.structuredContent).toEqual(results[0]!.structuredContent);
    const open = await database.db
      .select({ id: s.chats.id })
      .from(s.chats)
      .where(and(eq(s.chats.teammateId, ids.wren), isNull(s.chats.archivedAt)));
    expect(open).toEqual([{ id: results[0]!.structuredContent.chat.id }]);
    expect(await messagesFrom(requestClientId("delegate", "req-race"))).toHaveLength(1);
  });

  it("delegate: a retry is answered from what was sent, even after the lead or the main chat changed", async () => {
    const byLead = { brief: "Plan the offsite.", requestId: "req-lead-moved" };
    const first = await tool<SentFacts>("delegate", byLead);
    expect(first.structuredContent.teammate.name).toBe("Scout");
    await database.db
      .update(s.teammates)
      .set({ isLead: false })
      .where(eq(s.teammates.id, ids.scout));
    await database.db.update(s.teammates).set({ isLead: true }).where(eq(s.teammates.id, ids.sage));
    try {
      sent.length = 0;
      const again = await tool<SentFacts>("delegate", byLead);
      expect(again.isError, again.content[0]!.text).toBeFalsy();
      expect(again.structuredContent).toEqual(first.structuredContent);
      // Nothing was sent again: the answer is what the first call did.
      expect(sent).toEqual([]);
    } finally {
      await database.db
        .update(s.teammates)
        .set({ isLead: false })
        .where(eq(s.teammates.id, ids.sage));
      await database.db
        .update(s.teammates)
        .set({ isLead: true })
        .where(eq(s.teammates.id, ids.scout));
    }

    const toWren = { teammate: "Wren", brief: "Pack the books.", requestId: "req-chat-moved" };
    const before = await tool<SentFacts>("delegate", toWren);
    // The owner archived Wren's main chat and started another.
    await database.db
      .update(s.chats)
      .set({ archivedAt: new Date(), main: false })
      .where(eq(s.chats.id, before.structuredContent.chat.id));
    await mainChatOf(ids.wren, "if-none");
    sent.length = 0;
    const after = await tool<SentFacts>("delegate", toWren);
    expect(after.isError, after.content[0]!.text).toBeFalsy();
    expect(after.structuredContent).toMatchObject({
      runId: before.structuredContent.runId,
      teammate: { id: ids.wren, name: "Wren" },
      chat: { id: before.structuredContent.chat.id, name: "a chat that is archived now" },
    });
    expect(sent).toEqual([]);
  });

  it("delegate: an unknown teammate, the hourly limit, or a worker that doesn't answer is said plainly", async () => {
    const unknown = await tool("delegate", {
      teammate: "Atlas",
      brief: "Hi",
      requestId: "req-atlas",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toBe(
      'There is no teammate called "Atlas". The teammates are Scout, Sage and Wren.',
    );
    expect(sent).toEqual([]);

    const limit =
      "ChatGPT already sent 30 messages to teammates in the last hour, the most it can. Try again later, or send it in open-bot.";
    refusals.set("/internal/chats/", { status: 429, error: limit, code: "TOO_MANY_REQUESTS" });
    const limited = await tool("delegate", { teammate: "Sage", brief: "Hi", requestId: "req-2" });
    expect(limited.isError).toBe(true);
    expect(limited.content[0]!.text).toBe(limit);

    refusals.set("/internal/chats/", { status: 503, error: "Down.", code: "SERVICE_UNAVAILABLE" });
    const down = await tool("delegate", { teammate: "Sage", brief: "Hi", requestId: "req-3" });
    expect(down.isError).toBe(true);
    expect(down.content[0]!.text).toContain("Call again with the same requestId");
  });

  it("reply_to_teammate: answers in the chat of the run that asked, to the teammate that asked", async () => {
    const result = await tool<SentFacts>("reply_to_teammate", {
      runId: ids.asking,
      answer: "Yes, the one near the river.",
      requestId: "reply-1",
    });
    expect(result.isError).toBeFalsy();
    expect(sent[0]).toEqual({
      path: `/internal/chats/${ids.group}/messages`,
      body: expect.objectContaining({
        clientId: requestClientId("reply_to_teammate", "reply-1"),
        mentions: [ids.sage],
        via: "chatgpt",
      }),
    });
    expect(result.content[0]!.text).toMatch(
      /^Sent your answer to Sage in Trip planning\. Run id [0-9a-f-]{36}\.$/,
    );
    // Answered by chat id, a group chat's message goes to its lead.
    const byChat = await tool<SentFacts>("reply_to_teammate", {
      chatId: ids.group,
      answer: "And book dinner.",
      requestId: "reply-2",
    });
    expect(byChat.structuredContent.teammate.name).toBe("Scout");
    expect(sent.at(-1)!.body).toMatchObject({ mentions: [] });

    for (const args of [{}, { runId: id() }, { runId: "nope" }, { chatId: id() }]) {
      const refusal = await tool("reply_to_teammate", { ...args, answer: "Hi", requestId: "r" });
      expect(refusal.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("reply_to_teammate: won't answer a run of a teammate that was archived since", async () => {
    const [gone] = await database.db
      .insert(s.teammates)
      .values({
        name: "Odo",
        slug: "odo",
        role: "Bookkeeper",
        color: "#a855f7",
        position: 9,
        archivedAt: new Date(),
      })
      .returning();
    const [run] = await database.db
      .insert(s.runs)
      .values({
        chatId: ids.group,
        teammateId: gone!.id,
        trigger: "user",
        prompt: "Which receipts?",
        status: "completed",
        finalText: "Should I file the March receipts too?",
      })
      .returning();
    const result = await tool("reply_to_teammate", {
      runId: run!.id,
      answer: "Yes, March too.",
      requestId: "reply-archived",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      "The teammate that ran it is archived, so nobody is waiting on this answer. Use delegate to hand it to a teammate on the team.",
    );
    expect(sent).toEqual([]);
  });

  it("stop_run: stops a run that is going, and says when there is nothing to stop", async () => {
    const stopped = await tool<StoppedFacts>("stop_run", { runId: ids.running });
    expect(stopped.isError).toBeFalsy();
    expect(sent.map((entry) => entry.path)).toEqual([`/internal/runs/${ids.running}/stop`]);
    expect(stopped.content[0]!.text).toBe(
      `Stopped Sage's run ${ids.running}: Draft the newsletter. What it did so far stays in the chat.`,
    );

    sent.length = 0;
    const finished = await tool("stop_run", { runId: ids.done });
    expect(finished.isError).toBe(true);
    expect(finished.content[0]!.text).toBe(
      `Sage's run ${ids.done} already finished, so there is nothing to stop.`,
    );
    const unknown = await tool("stop_run", { runId: id() });
    expect(unknown.isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it("decide_approval: decides once via ChatGPT, says so again on a retry, and won't change a decision", async () => {
    const approved = await tool<DecidedFacts>("decide_approval", {
      approvalId: ids.approval,
      decision: "approve",
      note: "Only to the subscribers.",
    });
    expect(approved.isError).toBeFalsy();
    expect(sent[0]).toEqual({
      path: `/internal/approvals/${ids.approval}/decide`,
      body: expect.objectContaining({ decision: "approved", alwaysAllow: null, via: "chatgpt" }),
    });
    expect(sent[1]).toEqual({
      path: `/internal/chats/${ids.sageChat}/messages`,
      body: expect.objectContaining({ text: "Only to the subscribers.", via: "chatgpt" }),
    });
    expect(approved.content[0]!.text).toBe(
      "Approved for Sage: Send the newsletter to 200 people. Sage goes ahead now. Your note went to Sage too.",
    );
    const [row] = await database.db
      .select()
      .from(s.approvals)
      .where(eq(s.approvals.id, ids.approval));
    expect(row).toMatchObject({ status: "approved", decidedVia: "chatgpt" });

    // The same answer again: done already, and the note isn't sent twice.
    const again = await tool<DecidedFacts>("decide_approval", {
      approvalId: ids.approval,
      decision: "approve",
      note: "Only to the subscribers.",
    });
    expect(again.isError).toBeFalsy();
    expect(again.structuredContent.already).toBe(true);
    expect(again.content[0]!.text).toContain(
      "This was already approved: Send the newsletter to 200 people.",
    );
    expect(await messagesFrom(requestClientId("decide_approval", ids.approval))).toHaveLength(1);

    // The other answer can't undo it.
    const changed = await tool("decide_approval", { approvalId: ids.approval, decision: "deny" });
    expect(changed.isError).toBe(true);
    expect(changed.content[0]!.text).toBe(
      "Sage's approval was already approved, in open-bot or by an earlier call: Send the newsletter to 200 people. It can't be changed now.",
    );
    const decidedElsewhere = await tool("decide_approval", {
      approvalId: ids.decided,
      decision: "approve",
    });
    expect(decidedElsewhere.isError).toBe(true);
    expect(decidedElsewhere.content[0]!.text).toContain("already denied");

    for (const approvalId of [id(), "not-an-id"]) {
      const unknown = await tool("decide_approval", { approvalId, decision: "approve" });
      expect(unknown.isError).toBe(true);
      expect(unknown.content[0]!.text).toContain(`There is no approval with the id ${approvalId}.`);
    }
  });

  it("decide_approval: a note that can't go doesn't undo the decision, and says why", async () => {
    const pending = async (title: string) => {
      const [row] = await database.db
        .insert(s.approvals)
        .values({
          runId: ids.running,
          teammateId: ids.sage,
          chatId: ids.sageChat,
          kind: "action",
          title,
          itemId: `approval-${randomUUID()}`,
        })
        .returning();
      return row!.id;
    };
    const statusOf = async (approvalId: string) =>
      (await database.db.select().from(s.approvals).where(eq(s.approvals.id, approvalId)))[0]!
        .status;

    const limit =
      "ChatGPT already sent 30 messages to teammates in the last hour, the most it can. Try again later, or send it in open-bot.";
    refusals.set("/internal/chats/", { status: 429, error: limit, code: "TOO_MANY_REQUESTS" });
    const limited = await pending("Pay the invoice");
    const paid = await tool<DecidedFacts>("decide_approval", {
      approvalId: limited,
      decision: "approve",
      note: "Use the company card.",
    });
    expect(paid.isError).toBeFalsy();
    expect(paid.structuredContent).toMatchObject({
      decision: "approved",
      already: false,
      noteSent: false,
      noteProblem: limit,
    });
    expect(paid.content[0]!.text).toBe(
      `Approved for Sage: Pay the invoice. Sage goes ahead now. Your note didn't go to Sage: ${limit}`,
    );
    expect(await statusOf(limited)).toBe("approved");

    refusals.set("/internal/chats/", { status: 503, error: "Down.", code: "SERVICE_UNAVAILABLE" });
    const unsure = await pending("Email the landlord");
    const denied = await tool<DecidedFacts>("decide_approval", {
      approvalId: unsure,
      decision: "deny",
      note: "I'll call them myself.",
    });
    expect(denied.isError).toBeFalsy();
    expect(denied.structuredContent).toMatchObject({ decision: "denied", noteSent: false });
    expect(denied.content[0]!.text).toBe(
      "Denied for Sage: Email the landlord. Sage won't do it. Your note didn't go to Sage: open-bot didn't answer in time, so it isn't sure it arrived. Call decide_approval again with the same decision and note: the note is sent once, and the decision stands.",
    );
    expect(denied.content[0]!.text).not.toContain("requestId");
    expect(await statusOf(unsure)).toBe("denied");

    // Doing as it says: the decision stands, and the note goes now.
    refusals.clear();
    const retried = await tool<DecidedFacts>("decide_approval", {
      approvalId: unsure,
      decision: "deny",
      note: "I'll call them myself.",
    });
    expect(retried.structuredContent).toMatchObject({
      already: true,
      noteSent: true,
      noteProblem: null,
    });
    expect(await messagesFrom(requestClientId("decide_approval", unsure))).toHaveLength(1);
  });
});
