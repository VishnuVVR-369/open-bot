import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { READ_TOOLS } from "./read-tools";
import { registerTools } from "./tool";
import { WRITE_TOOLS } from "./write-tools";

/** Adds open-bot's tools to an MCP server: the reads, then the writes. */
export function registerOpenBotTools(mcp: McpServer): void {
  registerTools(mcp, [...READ_TOOLS, ...WRITE_TOOLS]);
}
