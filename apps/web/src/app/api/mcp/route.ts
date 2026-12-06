import { mcpEndpoint } from "@/features/chatgpt-access/server";

export const dynamic = "force-dynamic";

/**
 * The MCP endpoint ChatGPT calls for the owner (MCP 2026-07-28, POST only). Authenticated by an
 * OAuth access token the owner allowed on the consent page, never by cookies.
 */
export const POST = mcpEndpoint;
