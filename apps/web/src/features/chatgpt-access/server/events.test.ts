import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { CHATGPT_EVENT_NAMES } from "@open-bot/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";

const worker = vi.hoisted(() => ({
  chatgptEvents: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock("@/lib/server/worker", () => ({ worker }));

const { attachEvents, EVENTS_EXTENSION } = await import("./events");

const VERSION = "2026-07-28";
const PRINCIPAL = { clientId: "https://chatgpt.com/oauth/client.json", userId: "owner" };
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const CALLBACK = "https://connectors.api.openai.com/webhook/mcp-events/abc";

const handler = createMcpHandler(
  () => {
    const mcp = new McpServer({ name: "open-bot", version: "1.0.0" });
    attachEvents(mcp, PRINCIPAL);
    return mcp;
  },
  { legacy: "reject" },
);

/** One MCP request as ChatGPT sends it (2026-07-28, per-request `_meta`). */
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await handler.fetch(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": VERSION,
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": VERSION,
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
  return JSON.parse(data) as {
    result?: Record<string, unknown>;
    error?: { code: number; message: string; data?: unknown };
  };
}

describe("MCP Events on the ChatGPT endpoint", () => {
  beforeEach(() => vi.clearAllMocks());

  it("advertises the extension, and the top-level key ChatGPT was built against", async () => {
    const { result } = await rpc("server/discover");
    const capabilities = result!.capabilities as Record<string, unknown>;
    expect(capabilities.extensions).toMatchObject({ [EVENTS_EXTENSION]: {} });
    expect(capabilities.events).toEqual({});
  });

  it("lists every event, each with webhook delivery and both schemas", async () => {
    const { result } = await rpc("events/list");
    expect(result!.resultType).toBe("complete");
    const events = result!.events as { name: string; delivery: string[] }[];
    expect(events.map((event) => event.name)).toEqual([...CHATGPT_EVENT_NAMES]);
    for (const event of events)
      expect(event).toMatchObject({
        delivery: ["webhook"],
        inputSchema: { type: "object" },
        payloadSchema: { type: "object" },
      });
  });

  it("subscribes through the worker, as the token's principal", async () => {
    worker.chatgptEvents.subscribe.mockResolvedValue({
      result: {
        id: "sub_1",
        refreshBefore: "2026-12-07T00:00:00.000Z",
        cursor: "n1_0_x",
        truncated: false,
      },
    });
    const { result } = await rpc("events/subscribe", {
      name: "run_finished",
      arguments: {},
      delivery: { mode: "webhook", url: CALLBACK, secret: SECRET },
      cursor: null,
    });
    expect(result).toMatchObject({ resultType: "complete", id: "sub_1", truncated: false });
    expect(worker.chatgptEvents.subscribe).toHaveBeenCalledWith({
      ...PRINCIPAL,
      name: "run_finished",
      arguments: {},
      delivery: { mode: "webhook", url: CALLBACK, secret: SECRET },
      cursor: null,
      ttlMs: undefined,
      maxAgeMs: undefined,
    });
  });

  it("answers with the worker's MCP error, code and data intact", async () => {
    worker.chatgptEvents.subscribe.mockResolvedValue({
      error: {
        code: -32015,
        message: "The callback didn't pass verification.",
        data: { reason: "challenge_failed" },
      },
    });
    const { error } = await rpc("events/subscribe", {
      name: "run_finished",
      delivery: { url: CALLBACK, secret: SECRET },
    });
    expect(error).toEqual({
      code: -32015,
      message: "The callback didn't pass verification.",
      data: { reason: "challenge_failed" },
    });
  });

  it("unsubscribes by the subscription's key", async () => {
    worker.chatgptEvents.unsubscribe.mockResolvedValue({ result: {} });
    const { result } = await rpc("events/unsubscribe", {
      name: "approval_requested",
      arguments: { teammates: ["Ada"] },
      delivery: { url: CALLBACK },
    });
    expect(result).toMatchObject({ resultType: "complete" });
    expect(worker.chatgptEvents.unsubscribe).toHaveBeenCalledWith({
      ...PRINCIPAL,
      name: "approval_requested",
      arguments: { teammates: ["Ada"] },
      delivery: { url: CALLBACK },
    });
  });
});
