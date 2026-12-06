import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";

/**
 * Stands in for ChatGPT's webhook receiver for MCP Events: where ChatGPT asks open-bot to deliver
 * the events it subscribed to. It echoes each verification challenge, as ChatGPT does, and
 * records every POST with whether its Standard Webhooks signature checks out under the secret
 * ChatGPT gave for that callback. Start the worker with:
 *
 *   CHATGPT_WEBHOOK_BASE_URL=http://127.0.0.1:4798 pnpm dev
 *
 * The worker then POSTs callbacks on `https://connectors.api.openai.com/...` here, keeping their
 * path, so subscriptions keep ChatGPT's real callback URLs; production refuses that setting.
 */

export const CHATGPT_WEBHOOKS_PORT = 4798;
export const CHATGPT_WEBHOOKS_URL = `http://127.0.0.1:${CHATGPT_WEBHOOKS_PORT}`;
const CALLBACK_ORIGIN = "https://connectors.api.openai.com";

export interface Delivery {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> & { type?: string; name?: string; data?: Record<string, unknown> };
  /** Signed with the callback's secret, with a timestamp within five minutes. */
  verified: boolean;
}

export class ChatgptWebhooks {
  private server: http.Server | null = null;
  /** Each callback's path and the secret ChatGPT gave open-bot for it. */
  private readonly secrets = new Map<string, string>();
  private waiting: { match: (delivery: Delivery) => boolean; resolve: (d: Delivery) => void }[] =
    [];
  /** Every POST open-bot made, in order. */
  received: Delivery[] = [];

  async start() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(CHATGPT_WEBHOOKS_PORT, "127.0.0.1", resolve);
    });
  }

  async close() {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
    this.server = null;
  }

  /** A new callback, as ChatGPT makes one per subscription: its URL and its `whsec_` secret. */
  callback(id: string) {
    const path = `/webhook/mcp-events/${id}`;
    const secret = `whsec_${randomBytes(32).toString("base64")}`;
    this.secrets.set(path, secret);
    return { url: `${CALLBACK_ORIGIN}${path}`, path, secret };
  }

  /** Resolves with the first POST, already made or still to come, that matches. */
  next(match: (delivery: Delivery) => boolean): Promise<Delivery> {
    const seen = this.received.find(match);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve) => this.waiting.push({ match, resolve }));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = new URL(req.url ?? "/", CHATGPT_WEBHOOKS_URL).pathname;
      const secret = this.secrets.get(path);
      if (req.method !== "POST" || !secret) {
        res.writeHead(404).end();
        return;
      }
      const delivery: Delivery = {
        path,
        headers: req.headers,
        body: JSON.parse(raw),
        verified: verify(req.headers, raw, secret),
      };
      this.received.push(delivery);
      for (const waiter of this.waiting.filter((entry) => entry.match(delivery))) {
        this.waiting.splice(this.waiting.indexOf(waiter), 1);
        waiter.resolve(delivery);
      }
      // A forged or stale POST is refused, as ChatGPT would.
      if (!delivery.verified) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          delivery.body.type === "verification" ? { challenge: delivery.body.challenge } : {},
        ),
      );
    });
  }
}

/** A Standard Webhooks signature check, as a receiver makes it. */
function verify(headers: http.IncomingHttpHeaders, body: string, secret: string): boolean {
  const id = String(headers["webhook-id"] ?? "");
  const timestamp = Number(headers["webhook-timestamp"]);
  if (!id || !Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300)
    return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return String(headers["webhook-signature"] ?? "")
    .split(" ")
    .some((signature) => {
      const [version, mac] = signature.split(",");
      const given = Buffer.from(mac ?? "", "base64");
      return (
        version === "v1" && given.length === expected.length && timingSafeEqual(given, expected)
      );
    });
}
