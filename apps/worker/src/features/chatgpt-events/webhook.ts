// Signed POSTs to ChatGPT's webhook callbacks: Standard Webhooks signatures, and a connection
// that goes only to a public address checked just before it is made.
import { createHmac } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import {
  CHATGPT_CALLBACK_HOSTS,
  webhookSecretBytes,
  type ChatgptDeliveryError,
} from "@open-bot/domain";
import { BlockedDestinationError, resolvePublicAddress, type Resolver } from "@open-bot/egress";

/** MCP Events asks servers to keep bodies at or under this; bigger ones are never sent. */
export const MAX_BODY_BYTES = 256 * 1024;
/** How much of an answer is read: a challenge echo is tiny, and nothing else is used. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body` under the `whsec_` secret's bytes. */
export function webhookSignature(
  secret: string,
  id: string,
  timestamp: number,
  body: string,
): string {
  const key = webhookSecretBytes(secret);
  if (!key) throw new Error("Not a Standard Webhooks secret.");
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return `v1,${mac}`;
}

export interface WebhookRequest {
  url: string;
  secret: string;
  subscriptionId: string;
  /** `webhook-id`: the same on every retry of one message. */
  messageId: string;
  body: string;
}

export interface WebhookOptions {
  timeoutMs: number;
  /** How callback hosts are looked up; tests swap it. */
  resolve?: Resolver;
  /**
   * Tests only (`CHATGPT_WEBHOOK_BASE_URL`): POST ChatGPT's callbacks to this stand-in instead,
   * keeping their path. The worker refuses to start with it in production.
   */
  standInBase?: string;
}

export type WebhookAnswer =
  | { ok: true; status: number; body: string }
  | { ok: false; status: number | null; error: ChatgptDeliveryError };

/** The category MCP Events reports for a failed connection, never the endpoint's own words. */
function failure(error: unknown): ChatgptDeliveryError {
  if (error instanceof BlockedDestinationError) return "connection_refused";
  const name = (error as { name?: string }).name;
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  const code = String((error as { code?: string }).code ?? "");
  if (/CERT|SSL|TLS|ERR_SSL/i.test(code)) return "tls_error";
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return "timeout";
  return "connection_refused";
}

/** Where a request for `url` really goes, and whether that address must be public. */
function destination(url: URL, standInBase: string | undefined): { target: URL; pinned: boolean } {
  if (standInBase && CHATGPT_CALLBACK_HOSTS.includes(url.hostname))
    return { target: new URL(`${url.pathname}${url.search}`, standInBase), pinned: false };
  return { target: url, pinned: true };
}

/**
 * POSTs a signed body to a callback and reads the start of its answer. The host is resolved
 * once, every address it has must be public (the egress agents' IP policy), and the connection
 * goes to that address, with the host name kept for `Host` and TLS. Never a redirect, never a
 * proxy, never a reused connection.
 */
export async function postWebhook(
  request: WebhookRequest,
  options: WebhookOptions,
): Promise<WebhookAnswer> {
  const { target, pinned } = destination(new URL(request.url), options.standInBase);
  const signal = AbortSignal.timeout(options.timeoutMs);
  let lookup: LookupFunction | undefined;
  try {
    if (pinned) {
      if (target.protocol !== "https:") throw new BlockedDestinationError(target.host);
      const address = await resolvePublicAddress(target.hostname, options.resolve);
      const family = isIP(address);
      lookup = (_host, lookupOptions, callback) => {
        if (lookupOptions.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      };
    }
  } catch (error) {
    return { ok: false, status: null, error: failure(error) };
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const client = target.protocol === "https:" ? https : http;
  try {
    const { status, body } = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = client.request(
          target,
          {
            method: "POST",
            // A fresh agent: no pooled connection, and no proxy from the environment.
            agent: false,
            lookup,
            signal,
            headers: {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(request.body),
              "user-agent": "open-bot-events/1.0",
              "webhook-id": request.messageId,
              "webhook-timestamp": String(timestamp),
              "webhook-signature": webhookSignature(
                request.secret,
                request.messageId,
                timestamp,
                request.body,
              ),
              "x-mcp-subscription-id": request.subscriptionId,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size <= MAX_ANSWER_BYTES) chunks.push(chunk);
              else res.destroy();
            });
            const done = () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
              });
            res.on("end", done);
            res.on("close", done);
            res.on("error", reject);
          },
        );
        req.on("error", reject);
        req.end(request.body);
      },
    );
    if (status >= 200 && status < 300) return { ok: true, status, body };
    return { ok: false, status, error: status >= 500 ? "http_5xx" : "http_4xx" };
  } catch (error) {
    return { ok: false, status: null, error: failure(error) };
  }
}
