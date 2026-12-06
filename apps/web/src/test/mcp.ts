import type { McpServer } from "@modelcontextprotocol/server";

export const MCP_VERSION = "2026-07-28";

/** A tool's answer, as ChatGPT gets it. */
export interface ToolResult<T> {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent: T;
}

/**
 * An MCP client that speaks to a server built by `register`, as ChatGPT does (2026-07-28, one
 * request per call), without HTTP or a token: the tools themselves, end to end.
 */
export async function mcpCaller(register: (mcp: McpServer) => void) {
  const { McpServer, createMcpHandler } = await import("@modelcontextprotocol/server");
  const handler = createMcpHandler(
    () => {
      const mcp = new McpServer({ name: "open-bot", version: "1.0.0" });
      register(mcp);
      return mcp;
    },
    { legacy: "reject" },
  );
  let next = 1;
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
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
  const tool = <T>(name: string, args: Record<string, unknown> = {}) =>
    call("tools/call", { name, arguments: args }) as Promise<ToolResult<T>>;
  return { call, tool };
}
