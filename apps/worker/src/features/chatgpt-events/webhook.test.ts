import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifySignature } from "../../testing/chatgpt-events";
import { postWebhook, webhookSignature, type WebhookOptions } from "./webhook";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const OLD_SECRET = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;
const HOST = "connectors.api.openai.com";
const callback = () => `https://${HOST}/webhook/mcp-events/abc`;

describe("webhookSignature", () => {
  it("matches the Standard Webhooks reference signature", () => {
    expect(
      webhookSignature(
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
        1614265330,
        '{"test": 2432232314}',
      ),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("refuses a secret that isn't one", () => {
    expect(() => webhookSignature("not-a-secret", "msg_1", 1, "{}")).toThrow();
  });
});

const request = {
  url: callback(),
  secrets: [SECRET],
  subscriptionId: "sub_test",
  messageId: "msg_test",
  body: "{}",
};

/** Where the worker will and won't POST, without the stand-in: the production path. */
describe("ChatGPT callbacks reach only public addresses", () => {
  it.each([
    ["the loopback address", "127.0.0.1"],
    ["a private address", "10.1.2.3"],
    ["the cloud metadata address", "169.254.169.254"],
    ["a carrier-grade NAT address", "100.64.0.1"],
    ["an IPv6 unique local address", "fd00::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
  ])("refuses a callback host that resolves to %s", async (_, address) => {
    const resolve = async () => [{ address, family: address.includes(":") ? 6 : 4 }];
    expect(await postWebhook(request, { timeoutMs: 1_000, resolve })).toEqual({
      ok: false,
      status: null,
      error: "connection_refused",
    });
  });

  it("refuses when any one of the host's addresses is private", async () => {
    const resolve = async () => [
      { address: "203.0.113.10", family: 4 },
      { address: "192.168.1.1", family: 4 },
    ];
    expect(await postWebhook(request, { timeoutMs: 1_000, resolve })).toMatchObject({
      ok: false,
      error: "connection_refused",
    });
  });

  it("refuses plain http even to an allowed host", async () => {
    let looked = false;
    const resolve = async () => {
      looked = true;
      return [{ address: "203.0.113.10", family: 4 }];
    };
    const answer = await postWebhook(
      { ...request, url: "http://connectors.api.openai.com/webhook" },
      { timeoutMs: 1_000, resolve },
    );
    expect(answer).toMatchObject({ ok: false, error: "connection_refused" });
    expect(looked).toBe(false);
  });

  it("sends the stand-in only ChatGPT's own callbacks, never another host", async () => {
    let looked = "";
    const resolve = async (host: string) => {
      looked = host;
      return [{ address: "10.0.0.1", family: 4 }];
    };
    const answer = await postWebhook(
      { ...request, url: "https://example.com/hook" },
      { timeoutMs: 1_000, resolve, standInBase: "http://127.0.0.1:9" },
    );
    expect(looked).toBe("example.com");
    expect(answer).toMatchObject({ ok: false, error: "connection_refused" });
  });

  it("counts a DNS lookup that never answers against the timeout", async () => {
    const resolve = () => new Promise<never>(() => {});
    expect(await postWebhook(request, { timeoutMs: 50, resolve })).toEqual({
      ok: false,
      status: null,
      error: "timeout",
    });
  });
});

/** A certificate for ChatGPT's callback host, made for this run and trusted by these tests only. */
function certificate(dir: string, name: string) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${HOST}`,
      "-addext",
      `subjectAltName=DNS:${HOST}`,
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
}

type Seen = { headers: IncomingHttpHeaders; servername: string | false | null; body: string };

/**
 * The production transport end to end: the host resolved and pinned through the custom lookup,
 * https with the host name kept for `Host` and TLS, to a local server standing in for ChatGPT.
 */
describe("a callback through the pinned https path", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chatgpt-webhook-"));
  const seen: Seen[] = [];
  let server: https.Server;
  let port = 0;
  let trusted = "";
  let untrusted = "";

  beforeAll(async () => {
    const own = certificate(dir, "callback");
    trusted = own.cert;
    untrusted = certificate(dir, "other").cert;
    server = https.createServer({ key: own.key, cert: own.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen.push({
          headers: req.headers,
          servername: (req.socket as TLSSocket).servername,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        if (req.url?.endsWith("/moved"))
          return res.writeHead(307, { location: "https://169.254.169.254/" }).end();
        res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  const options = (ca: string): WebhookOptions => ({
    timeoutMs: 2_000,
    resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    testTransport: { isAllowedAddress: (address) => address === "127.0.0.1", ca },
  });
  const at = (pathname: string) => `https://${HOST}:${port}${pathname}`;

  it("delivers to the pinned address, with the host name for Host and TLS, signed under every secret", async () => {
    seen.length = 0;
    const answer = await postWebhook(
      {
        ...request,
        url: at("/webhook/mcp-events/abc"),
        secrets: [SECRET, OLD_SECRET],
        body: '{"name":"run_finished"}',
      },
      options(trusted),
    );
    expect(answer).toEqual({ ok: true, status: 200, body: '{"ok":true}' });
    expect(seen).toHaveLength(1);
    const [arrived] = seen;
    expect(arrived!.headers.host).toBe(`${HOST}:${port}`);
    expect(arrived!.servername).toBe(HOST);
    expect(arrived!.body).toBe('{"name":"run_finished"}');
    // Two signatures, space-separated: the receiver verifies under either secret.
    expect(String(arrived!.headers["webhook-signature"]).split(" ")).toHaveLength(2);
    for (const secret of [SECRET, OLD_SECRET])
      expect(verifySignature(arrived!.headers, arrived!.body, secret)).toBe(true);
  });

  it("refuses a certificate it doesn't trust", async () => {
    seen.length = 0;
    expect(
      await postWebhook({ ...request, url: at("/webhook/mcp-events/abc") }, options(untrusted)),
    ).toEqual({ ok: false, status: null, error: "tls_error" });
    expect(seen).toEqual([]);
  });

  it("doesn't follow a redirect, and reports it as a refusal, not a 4xx", async () => {
    seen.length = 0;
    expect(await postWebhook({ ...request, url: at("/moved") }, options(trusted))).toEqual({
      ok: false,
      status: 307,
      error: "connection_refused",
    });
    expect(seen).toHaveLength(1);
  });
});
