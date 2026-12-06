import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { toMessageView } from "@open-bot/api";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpCaller } from "@/test/mcp";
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
 * The tools ChatGPT acts with, over MCP as it speaks it. The worker is a stand-in that saves what
 * it is sent in the suite's database, as the real one does: the worker's own rules (one message
 * per id, the hourly limit, recording the source) are tested in the worker's suites.
 */
describe.skipIf(!url)("open-bot's MCP write tools", () => {
  const database = testDatabase(url);
  let s: typeof import("@open-bot/db");
  let tool: Awaited<ReturnType<typeof mcpCaller>>["tool"];
  /** What the web app asked the worker, newest last. */
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  /** A refusal the stand-in gives instead of its answer, by path prefix. */
  const refusals = new Map<string, { status: number; error: string; code: string }>();

  /** The worker's answers: what it would save and say. */
  async function answer(path: string, body: Record<string, unknown>): Promise<unknown> {
    const db = database.db;
    const send = path.match(/^\/internal\/chats\/([^/]+)\/messages$/);
    if (send) {
      const [saved] = await db
        .select()
        .from(s.messages)
        .where(eq(s.messages.clientId, body.clientId as string));
      if (saved) {
        if (saved.text !== body.text || saved.chatId !== send[1])
          return { status: 409, error: "That message id was already used.", code: "CONFLICT" };
        return toMessageView(saved);
      }
      const [chat] = await db.select().from(s.chats).where(eq(s.chats.id, send[1]!));
      const mentions = body.mentions as string[];
      const teammateId = mentions[0] ?? chat!.teammateId ?? ids.scout;
      const [message] = await db
        .insert(s.messages)
        .values({
          chatId: send[1]!,
          role: "user",
          text: body.text as string,
          mentions,
          clientId: body.clientId as string,
          via: body.via as "chatgpt",
          dispatchStatus: "dispatched",
        })
        .returning();
      const [run] = await db
        .insert(s.runs)
        .values({
          chatId: send[1]!,
          teammateId,
          trigger: "user",
          prompt: body.text as string,
          messageId: message!.id,
        })
        .returning();
      await db.insert(s.messageDispatches).values({
        messageId: message!.id,
        teammateId,
        kind: "run",
        status: "done",
        runId: run!.id,
      });
      return toMessageView(message!);
    }
    if (path === "/internal/chats/direct") {
      const [chat] = await db
        .insert(s.chats)
        .values({
          kind: "direct",
          title: "Wren",
          main: true,
          teammateId: body.teammateId as string,
        })
        .returning();
      return { chatId: chat!.id };
    }
    const stop = path.match(/^\/internal\/runs\/([^/]+)\/stop$/);
    if (stop) {
      await db.update(s.runs).set({ cancelRequestedAt: new Date() }).where(eq(s.runs.id, stop[1]!));
      return { ok: true };
    }
    const decide = path.match(/^\/internal\/approvals\/([^/]+)\/decide$/);
    if (decide) {
      const [decided] = await db
        .update(s.approvals)
        .set({
          status: body.decision as "approved",
          decidedAt: new Date(),
          decidedVia: body.via as "chatgpt",
        })
        .where(and(eq(s.approvals.id, decide[1]!), eq(s.approvals.status, "pending")))
        .returning();
      const [row] = await db.select().from(s.approvals).where(eq(s.approvals.id, decide[1]!));
      return { decided: Boolean(decided), status: row!.status };
    }
    return { status: 404, error: "No such route.", code: "NOT_FOUND" };
  }

  const worker = http.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://worker").pathname;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    sent.push({ path, body });
    response.setHeader("content-type", "application/json");
    const refusal = [...refusals].find(([prefix]) => path.startsWith(prefix))?.[1];
    const result = refusal ?? (await answer(path, body));
    if (typeof result === "object" && result && "error" in result) {
      const { status, error, code } = result as { status: number; error: string; code: string };
      response.statusCode = status;
      response.end(JSON.stringify({ error, code }));
      return;
    }
    response.end(JSON.stringify(result));
  });

  beforeAll(async () => {
    await database.create();
    await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("BETTER_AUTH_URL", "https://openbot.test");
    vi.stubEnv("WORKER_URL", `http://127.0.0.1:${(worker.address() as AddressInfo).port}`);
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

  beforeEach(() => {
    sent.length = 0;
    refusals.clear();
  });

  afterAll(async () => {
    await new Promise((resolve) => worker.close(resolve));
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
      "/internal/chats/direct",
      `/internal/chats/${result.structuredContent.chat.id}/messages`,
    ]);
    expect(sent[0]!.body).toEqual({ teammateId: ids.wren });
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
});
