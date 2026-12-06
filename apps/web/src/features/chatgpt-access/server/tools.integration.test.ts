import { randomUUID } from "node:crypto";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import type { RunEventPayload } from "@open-bot/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalsFacts } from "./tools/approvals";
import type { AutomationsFacts } from "./tools/automations";
import type { HistoryFacts } from "./tools/history";
import type { RunFacts } from "./tools/run";
import type { Team } from "./tools/team";
import type { TeammateStatusFacts } from "./tools/teammate-status";

const url = testDatabaseServer();
const MCP_VERSION = "2026-07-28";

/** A tool's answer, as ChatGPT gets it. */
interface ToolResult<T> {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent: T;
}

interface ListedTool {
  name: string;
  description: string;
  annotations: Record<string, boolean>;
  outputSchema: { type: string };
}

const id = () => randomUUID();
const ids = {
  scout: id(),
  sage: id(),
  chat: id(),
  sageChat: id(),
  current: id(),
  queued: id(),
  done: id(),
  waiting: id(),
  approval: id(),
};

/** The tools ChatGPT calls, over MCP as it speaks it, against a seeded database. */
describe.skipIf(!url)("open-bot's MCP tools", () => {
  const database = testDatabase(url);
  let call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;

  beforeAll(async () => {
    await database.create();
    process.env.DATABASE_URL = database.url;
    process.env.BETTER_AUTH_URL = "https://openbot.test";
    // No worker answers here, so the computer reads as offline.
    process.env.WORKER_URL = "http://127.0.0.1:9";
    const s = await import("@open-bot/db");
    const { db } = await import("@/lib/server/db");
    const now = Date.now();
    const ago = (minutes: number) => new Date(now - minutes * 60_000);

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
    ]);
    await db.insert(s.chats).values([
      { id: ids.chat, kind: "direct", title: "Lisbon trip", teammateId: ids.scout },
      { id: ids.sageChat, kind: "direct", title: "Sage", main: true, teammateId: ids.sage },
    ]);
    const asked = await db
      .insert(s.messages)
      .values({
        chatId: ids.chat,
        role: "user",
        text: "Find flights to Lisbon under 300 euros",
        createdAt: ago(61),
      })
      .returning({ id: s.messages.id });
    const run = (runId: string, extra: Record<string, unknown>) => ({
      id: runId,
      chatId: ids.chat,
      teammateId: ids.scout,
      trigger: "user" as const,
      prompt: "Find flights to Lisbon under 300 euros",
      ...extra,
    });
    await db.insert(s.runs).values([
      run(ids.done, {
        messageId: asked[0]!.id,
        status: "completed",
        createdAt: ago(60),
        startedAt: ago(59),
        completedAt: ago(55),
        finalText: "TAP at 210 euros is the cheapest Lisbon flight.",
      }),
      run(ids.current, {
        prompt: "Compare hotels near Alfama",
        status: "running",
        createdAt: ago(10),
        startedAt: ago(9),
      }),
      run(ids.queued, { prompt: "Book the cheapest one", status: "queued", createdAt: ago(5) }),
      {
        id: ids.waiting,
        chatId: ids.sageChat,
        teammateId: ids.sage,
        trigger: "user" as const,
        prompt: "Publish the newsletter",
        status: "waiting" as const,
        waitingFor: "approval" as const,
        createdAt: ago(20),
        startedAt: ago(19),
      },
    ]);
    const at = ago(56).toISOString();
    const events: { runId: string; chatId: string; payload: RunEventPayload }[] = [
      {
        runId: ids.done,
        chatId: ids.chat,
        payload: {
          type: "item",
          item: {
            id: "page",
            kind: "page",
            pageId: id(),
            versionId: id(),
            version: 1,
            title: "Lisbon flights",
            summary: "",
            status: "completed",
            startedAt: at,
          },
        },
      },
      {
        runId: ids.done,
        chatId: ids.chat,
        payload: {
          type: "item",
          item: {
            id: "final",
            kind: "message",
            phase: "final",
            text: "TAP at 210 euros is the cheapest Lisbon flight.",
            status: "completed",
            startedAt: at,
          },
        },
      },
      {
        runId: ids.current,
        chatId: ids.chat,
        payload: {
          type: "item",
          item: {
            id: "plan",
            kind: "plan",
            steps: [
              { step: "List hotels", status: "completed" },
              { step: "Compare prices", status: "inProgress" },
            ],
            status: "running",
            startedAt: at,
          },
        },
      },
      {
        runId: ids.waiting,
        chatId: ids.sageChat,
        payload: {
          type: "item",
          item: {
            id: "approval",
            kind: "approval",
            approvalId: ids.approval,
            approvalKind: "action",
            title: "Send the newsletter to 200 people",
            detail: "",
            decision: "pending",
            status: "running",
            startedAt: at,
          },
        },
      },
    ];
    await db.insert(s.runEvents).values(events);
    await db.insert(s.approvals).values({
      id: ids.approval,
      runId: ids.waiting,
      teammateId: ids.sage,
      chatId: ids.sageChat,
      kind: "action",
      title: "Send the newsletter to 200 people",
      detail: "It goes to the whole list.",
      itemId: "approval",
      createdAt: ago(18),
    });
    await db.insert(s.schedules).values({
      teammateId: ids.sage,
      title: "Morning news",
      prompt: "Check the news",
      kind: "cron",
      cron: "0 8 * * *",
      timezone: "Europe/Berlin",
      createdBy: "user",
      nextRunAt: new Date(now + 3 * 60 * 60_000),
    });

    const { McpServer, createMcpHandler } = await import("@modelcontextprotocol/server");
    const { registerOpenBotTools } = await import("./tools");
    const handler = createMcpHandler(
      () => {
        const mcp = new McpServer({ name: "open-bot", version: "1.0.0" });
        registerOpenBotTools(mcp);
        return mcp;
      },
      { legacy: "reject" },
    );
    let next = 1;
    call = async (method, params = {}) => {
      const response = await handler.fetch(
        new Request("https://openbot.test/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": MCP_VERSION,
            "mcp-method": method,
            ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: next++,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
                "io.modelcontextprotocol/clientInfo": { name: "openai-mcp", version: "1.0.0" },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
      );
      const text = await response.text();
      const data = response.headers.get("content-type")?.includes("text/event-stream")
        ? text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .at(-1)!
        : text;
      const body = JSON.parse(data);
      if (body.error) throw new Error(JSON.stringify(body.error));
      return body.result;
    };
  });

  afterAll(async () => {
    const { pool } = await import("@/lib/server/db");
    await pool.end();
    await database.drop();
  });

  const tool = <T>(name: string, args: Record<string, unknown> = {}) =>
    call("tools/call", { name, arguments: args }) as Promise<ToolResult<T>>;

  it("lists six read-only tools, each saying when to use it", async () => {
    const { tools } = (await call("tools/list")) as { tools: ListedTool[] };
    expect(tools.map((entry) => entry.name)).toEqual([
      "list_teammates",
      "teammate_status",
      "get_run",
      "list_approvals",
      "search_history",
      "list_automations",
    ]);
    for (const entry of tools) {
      expect(entry.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(entry.description).toMatch(/Use it /);
      expect(entry.outputSchema.type).toBe("object");
    }
  });

  it("list_teammates: each teammate's state, with work paused while the computer is offline", async () => {
    const result = await tool<Team>("list_teammates");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      computer: "offline",
      teammates: [
        expect.objectContaining({ id: ids.scout, name: "Scout", lead: true, state: "paused" }),
        expect.objectContaining({ id: ids.sage, name: "Sage", state: "needs_approval" }),
      ],
    });
    expect(result.content[0]!.text).toContain("Sage: Writer. Needs your approval.");
  });

  it("teammate_status: the run it is on, what waits its turn, and its last result", async () => {
    const result = await tool<TeammateStatusFacts>("teammate_status", { teammate: "scout" });
    expect(result.isError).toBeFalsy();
    const status = result.structuredContent;
    expect(status.current).toMatchObject({
      id: ids.current,
      status: "running",
      plan: { done: 1, total: 2, current: "Compare prices" },
    });
    expect(status.queued.map((run) => run.id)).toEqual([ids.queued]);
    expect(status.last).toMatchObject({ id: ids.done, status: "completed" });
    const text: string = result.content[0]!.text;
    expect(text).toContain("Now on: Compare hotels near Alfama.");
    expect(text).toContain("It is on step 2 of 2: Compare prices.");
    expect(text).toContain("The computer is offline, so this work is paused until it is back.");
    expect(text).toContain(`Book the cheapest one, run id ${ids.queued}.`);
    expect(text).toContain("Reply: TAP at 210 euros is the cheapest Lisbon flight.");
  });

  it("get_run: the reply and links to what the run made", async () => {
    const result = await tool<RunFacts>("get_run", { runId: ids.done });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      id: ids.done,
      teammate: "Scout",
      asked: "Find flights to Lisbon under 300 euros",
      chat: { id: ids.chat, name: "Lisbon trip" },
      url: `https://openbot.test/chats/${ids.chat}#run-${ids.done}`,
    });
    expect(result.structuredContent.pages[0]?.title).toBe("Lisbon flights");
    expect(result.content[0]!.text).toContain(
      "Pages it published: Lisbon flights, https://openbot.test/pages/",
    );
  });

  it("list_approvals: what waits on the owner, with the id to decide it by", async () => {
    const result = await tool<ApprovalsFacts>("list_approvals");
    expect(result.structuredContent.approvals).toEqual([
      expect.objectContaining({
        id: ids.approval,
        kind: "action",
        teammate: "Sage",
        what: "Send the newsletter to 200 people",
        why: "It goes to the whole list.",
      }),
    ]);
    expect(result.content[0]!.text).toContain(
      `Sage wants to do something: Send the newsletter to 200 people. It goes to the whole list.`,
    );
  });

  it("search_history: what was said, by whom and where", async () => {
    const result = await tool<HistoryFacts>("search_history", { query: "lisbon" });
    const results = result.structuredContent.results;
    expect(results.map((entry) => entry.from)).toEqual(["Scout", "the owner"]);
    expect(results[0]).toMatchObject({ runId: ids.done, chat: { name: "Lisbon trip" } });
    const short = await tool("search_history", { query: "x" });
    expect(short.isError).toBe(true);
  });

  it("list_automations: what runs on its own, for everyone or one teammate", async () => {
    const all = await tool<AutomationsFacts>("list_automations");
    expect(all.structuredContent.automations).toEqual([
      expect.objectContaining({ kind: "schedule", teammate: "Sage", title: "Morning news" }),
    ]);
    const scouts = await tool<AutomationsFacts>("list_automations", { teammate: "Scout" });
    expect(scouts.content[0]!.text).toBe("Scout has no automations.");
  });

  it("answers an unknown teammate or run with an error ChatGPT can act on", async () => {
    const teammate = await tool("teammate_status", { teammate: "Atlas" });
    expect(teammate.isError).toBe(true);
    expect(teammate.content[0]!.text).toBe(
      'There is no teammate called "Atlas". The teammates are Scout and Sage.',
    );
    for (const runId of ["not-a-run", id()]) {
      const run = await tool("get_run", { runId });
      expect(run.isError).toBe(true);
      expect(run.content[0]!.text).toContain(`There is no run with the id ${runId}.`);
    }
  });
});
