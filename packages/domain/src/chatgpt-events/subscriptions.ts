import { z } from "zod";
import { CHATGPT_EVENT_NAMES } from "./events";

export const chatgptEventNameSchema = z.enum(CHATGPT_EVENT_NAMES);

/** Where one event's delivery to one subscription stands. */
export const CHATGPT_DELIVERY_STATUSES = ["pending", "delivered", "failed"] as const;
export type ChatgptDeliveryStatus = (typeof CHATGPT_DELIVERY_STATUSES)[number];

/**
 * Why a delivery or a callback check failed, as MCP Events names it (`deliveryStatus.lastError`
 * and `CallbackEndpointError`'s `data.reason`). Never the endpoint's own words, so it can't be
 * used to read another server's answers.
 */
export const CHATGPT_DELIVERY_ERRORS = [
  "connection_refused",
  "timeout",
  "tls_error",
  "http_4xx",
  "http_5xx",
  "challenge_failed",
] as const;
export type ChatgptDeliveryError = (typeof CHATGPT_DELIVERY_ERRORS)[number];

/**
 * Hosts ChatGPT's webhook callbacks may be on. ChatGPT delivers events to
 * `https://connectors.api.openai.com/webhook/mcp-events/<id>`, and only ChatGPT can subscribe
 * (open-bot's MCP endpoint takes tokens issued to ChatGPT's clients), so no other host is ever
 * a legitimate callback. Keeping it to this list means a stolen token can't make the worker POST
 * anywhere else, on top of the address checks every POST gets.
 */
export const CHATGPT_CALLBACK_HOSTS: readonly string[] = ["connectors.api.openai.com"];

/** Why open-bot won't deliver to `url`, or null when it will. */
export function callbackUrlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "The callback URL isn't a URL.";
  }
  if (url.length > 2000) return "The callback URL is too long.";
  if (parsed.protocol !== "https:") return "The callback URL must use https.";
  if (parsed.username || parsed.password) return "The callback URL can't carry credentials.";
  if (parsed.hash) return "The callback URL can't have a fragment.";
  if (parsed.port && parsed.port !== "443") return "The callback URL must use port 443.";
  if (!CHATGPT_CALLBACK_HOSTS.includes(parsed.hostname))
    return `open-bot delivers events only to ChatGPT (${CHATGPT_CALLBACK_HOSTS.join(", ")}).`;
  return null;
}

/** Standard Webhooks symmetric secret: `whsec_` and the base64 of 24 to 64 bytes. */
export function webhookSecretBytes(secret: string): Uint8Array | null {
  if (!secret.startsWith("whsec_")) return null;
  const encoded = secret.slice("whsec_".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return null;
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  if (binary.length < 24 || binary.length > 64) return null;
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** JSON with object keys sorted, so equal arguments compare equal however they were written. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/**
 * A place in the stream of notifications: when one was made (microseconds since the epoch) and
 * its id, which orders notifications made in the same microsecond. Opaque to ChatGPT.
 */
export interface EventCursor {
  micros: bigint;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The cursor before every notification. */
export const START_CURSOR: EventCursor = {
  micros: BigInt(0),
  id: "00000000-0000-0000-0000-000000000000",
};

export function encodeCursor(cursor: EventCursor): string {
  return `n1_${cursor.micros}_${cursor.id}`;
}

/** The cursor in `text`, or null when it isn't one open-bot made. */
export function decodeCursor(text: string): EventCursor | null {
  const match = /^n1_(\d{1,20})_([0-9a-f-]{36})$/.exec(text);
  if (!match || !UUID.test(match[2]!)) return null;
  return { micros: BigInt(match[1]!), id: match[2]! };
}
