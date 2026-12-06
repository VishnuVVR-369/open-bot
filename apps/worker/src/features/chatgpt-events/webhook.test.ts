import { describe, expect, it } from "vitest";
import { postWebhook, webhookSignature } from "./webhook";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const callback = () => "https://connectors.api.openai.com/webhook/mcp-events/abc";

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

/** Where the worker will and won't POST, without the stand-in: the production path. */
describe("ChatGPT callbacks reach only public addresses", () => {
  const request = {
    url: callback(),
    secret: SECRET,
    subscriptionId: "sub_test",
    messageId: "msg_test",
    body: "{}",
  };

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
});
