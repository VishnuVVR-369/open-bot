import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { READ_TOOLS } from "./read-tools";
import { registerTools } from "./tool";

/** Adds open-bot's tools to an MCP server: the reads now, the writes (phase 3) beside them. */
export function registerOpenBotTools(mcp: McpServer): void {
  registerTools(mcp, READ_TOOLS);
}
