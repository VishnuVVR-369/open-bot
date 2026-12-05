import "server-only";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { TEAMMATE_ACTIVITIES } from "@open-bot/domain";
import { z } from "zod";
import { listAreas, listTeammates } from "@/features/teammates/server";
import { auth } from "@/lib/server/auth";
import { CHALLENGE_SCOPES, ISSUER, MCP_RESOURCE, MCP_SCOPE } from "@/lib/server/oauth-provider";
import { workerStatus } from "@/lib/server/worker-status";
import { hasChatgptConsent } from "./queries";
import { describeTeam } from "./team";

const teamSchema = z.object({
  teammates: z.array(
    z.object({
      name: z.string(),
      area: z.string().nullable(),
      job: z.string(),
      lead: z.boolean(),
      state: z.enum(TEAMMATE_ACTIVITIES),
      status: z.string(),
    }),
  ),
  computerOnline: z.boolean(),
});

/** open-bot as ChatGPT sees it: one server per request, as MCP 2026-07-28 serves. */
function server() {
  const mcp = new McpServer(
    { name: "open-bot", version: "1.0.0" },
    {
      instructions:
        "open-bot is the owner's team of AI teammates, each working on a shared computer. Use it to see who is on the team and what they are doing. If open-bot can't be reached, say so instead of guessing.",
    },
  );
  mcp.registerTool(
    "list_teammates",
    {
      title: "List teammates",
      description:
        "The owner's teammates in their order: each one's name, area of life, job, whether it is the lead, and whether it is idle, working or waiting for the owner.",
      outputSchema: teamSchema,
      annotations: {
        title: "List teammates",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const [team, areas, status] = await Promise.all([
        listTeammates(),
        listAreas(),
        workerStatus(),
      ]);
      const { text, ...structured } = describeTeam(team, areas, status?.computer.online ?? false);
      return { content: [{ type: "text", text }], structuredContent: structured };
    },
  );
  return mcp;
}

const handler = createMcpHandler(server, { legacy: "reject" });

/** The 401 that tells an MCP client to sign in again (RFC 6750 and RFC 9728). */
function invalidToken(description: string) {
  const metadata = `${ISSUER}/.well-known/oauth-protected-resource/api/mcp`;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: description }, id: null },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}", scope="${CHALLENGE_SCOPES.join(" ")}"`,
      },
    },
  );
}

/**
 * `POST /api/mcp`: a request from ChatGPT with an access token for this endpoint. The token must
 * be signed by open-bot, unexpired, bound to `/api/mcp` and carry the `openbot` scope; anything
 * else gets the 401 challenge that starts sign-in. A token whose client lost the owner's consent
 * (Disconnect in Settings) is refused too, though its signature is still good until it expires.
 */
export const mcpEndpoint = requireMcpAuth(
  auth,
  async (request, claims) => {
    const clientId = typeof claims.azp === "string" ? claims.azp : "";
    if (!claims.sub || !(await hasChatgptConsent(clientId, claims.sub)))
      return invalidToken("ChatGPT no longer has access to open-bot");
    return handler.fetch(request);
  },
  {
    resource: MCP_RESOURCE,
    issuer: ISSUER,
    requiredScopes: [MCP_SCOPE],
    challengeScopes: [...CHALLENGE_SCOPES],
  },
);
