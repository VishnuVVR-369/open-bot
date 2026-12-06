import "server-only";
import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { CHATGPT_EVENTS } from "@open-bot/domain";
import { z } from "zod";
import { worker } from "@/lib/server/worker";

/** The extension's identifier, under which servers advertise it (SEP-3415). */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** Who is asking: the ChatGPT OAuth client (`azp`) and the open-bot user (`sub`) of the token. */
export interface EventsPrincipal {
  clientId: string;
  userId: string;
}

const listParams = z.looseObject({ cursor: z.string().optional() });
const keyParams = {
  name: z.string().max(200),
  arguments: z.record(z.string(), z.unknown()).optional(),
};
const subscribeParams = z.looseObject({
  ...keyParams,
  delivery: z.looseObject({
    mode: z.string().max(50).optional(),
    url: z.string().max(4000),
    secret: z.string().max(500),
  }),
  cursor: z.string().max(200).nullable().optional(),
  ttlMs: z.number().int().nonnegative().nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().optional(),
});
const unsubscribeParams = z.looseObject({
  ...keyParams,
  delivery: z.looseObject({ url: z.string().max(4000) }),
});

type Outcome<T> =
  { result: T } | { error: { code: number; message: string; data?: Record<string, unknown> } };

/** The worker's answer as MCP's: a complete result, or its JSON-RPC error. */
function answer<T extends object>(outcome: Outcome<T>) {
  if ("error" in outcome)
    throw new ProtocolError(outcome.error.code, outcome.error.message, outcome.error.data);
  return { resultType: "complete" as const, ...outcome.result };
}

/**
 * Serves MCP Events (webhook delivery) on `mcp` for `principal`: `events/list` from the event
 * descriptors in `@open-bot/domain`, and `events/subscribe` and `events/unsubscribe` through the
 * worker, which owns subscriptions, checks callbacks and delivers. The request already passed
 * the endpoint's token and consent checks. Call before the server connects.
 */
export function attachEvents(mcp: McpServer, principal: EventsPrincipal | null): void {
  const server = mcp.server;
  server.setRequestHandler("events/list", { params: listParams }, () => ({
    resultType: "complete" as const,
    events: [...CHATGPT_EVENTS],
  }));
  server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params) => {
    if (!principal) throw new ProtocolError(-32024, "Subscribing needs a signed-in principal.");
    return answer(
      await worker.chatgptEvents.subscribe({
        ...principal,
        name: params.name,
        arguments: params.arguments ?? {},
        delivery: params.delivery,
        cursor: params.cursor ?? null,
        ttlMs: params.ttlMs,
        maxAgeMs: params.maxAgeMs,
      }),
    );
  });
  server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    if (!principal) throw new ProtocolError(-32024, "Unsubscribing needs a signed-in principal.");
    return answer(
      await worker.chatgptEvents.unsubscribe({
        ...principal,
        name: params.name,
        arguments: params.arguments ?? {},
        delivery: { url: params.delivery.url },
      }),
    );
  });
  // The extension's entry, and the top-level `events` the pre-SEP sketch used: ChatGPT was
  // built against the sketch, and SEP-3415 notes a deployed client still reads that key.
  server.registerCapabilities({
    extensions: { [EVENTS_EXTENSION]: {} },
    ...({ events: {} } as object),
  });
}
