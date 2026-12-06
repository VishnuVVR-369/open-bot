import { CHATGPT_DELIVERY_ERRORS } from "@open-bot/domain";
import { z } from "zod";
import { base, ok } from "../base";

/** Who subscribed: the ChatGPT OAuth client (`azp`) and the open-bot user (`sub`). */
const principal = {
  clientId: z.string().min(1).max(500),
  userId: z.string().min(1).max(200),
};

/**
 * What an `events/*` request answered, as MCP Events defines it: a result, or the JSON-RPC
 * error to send ChatGPT (`InvalidParams`, `NotFound`, `ResourceExhausted`,
 * `CallbackEndpointError`, ...). The worker decides; the web app's MCP endpoint passes it on.
 */
const errorOutcome = z.object({
  error: z.object({
    code: z.number().int(),
    message: z.string(),
    data: z.record(z.string(), z.unknown()).optional(),
  }),
});

export const subscribeResultSchema = z.object({
  id: z.string(),
  refreshBefore: z.string().nullable(),
  cursor: z.string().nullable(),
  truncated: z.boolean(),
  deliveryStatus: z
    .object({
      active: z.boolean(),
      lastDeliveryAt: z.string().nullable(),
      lastError: z.enum(CHATGPT_DELIVERY_ERRORS).nullable(),
      failedSince: z.string().optional(),
    })
    .optional(),
});
export type SubscribeResult = z.infer<typeof subscribeResultSchema>;

export const chatgptEventsContract = {
  /**
   * `events/subscribe`: create or refresh a webhook subscription. The callback is checked with
   * a signed challenge before a new subscription exists.
   */
  subscribe: base
    .route({ method: "POST", path: "/internal/chatgpt-events/subscribe" })
    .meta({ secretInput: true })
    .input(
      z.object({
        ...principal,
        name: z.string().max(200),
        arguments: z.record(z.string(), z.unknown()).default({}),
        delivery: z.object({
          mode: z.string().max(50).optional(),
          url: z.string().max(4000),
          secret: z.string().max(500),
        }),
        cursor: z.string().max(200).nullable().default(null),
        ttlMs: z.number().int().nonnegative().nullable().optional(),
        maxAgeMs: z.number().int().nonnegative().optional(),
      }),
    )
    .output(z.union([z.object({ result: subscribeResultSchema }), errorOutcome])),
  /** `events/unsubscribe`: end a subscription now, found by its key. */
  unsubscribe: base
    .route({ method: "POST", path: "/internal/chatgpt-events/unsubscribe" })
    .input(
      z.object({
        ...principal,
        name: z.string().max(200),
        arguments: z.record(z.string(), z.unknown()).default({}),
        delivery: z.object({ url: z.string().max(4000) }),
      }),
    )
    .output(z.union([z.object({ result: z.object({}) }), errorOutcome])),
  /**
   * End every subscription whose ChatGPT client no longer has the owner's consent (Disconnect).
   * Their pending events go to your phone and browsers instead.
   */
  prune: base
    .route({ method: "POST", path: "/internal/chatgpt-events/prune" })
    .output(ok.extend({ removed: z.number().int().nonnegative() })),
};
