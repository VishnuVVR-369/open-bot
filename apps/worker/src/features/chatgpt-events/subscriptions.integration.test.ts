import {
  chatgptEventDeliveries,
  chatgptEventSubscriptions,
  oauthProviderConsent,
} from "@open-bot/db";
import { testDatabaseServer } from "@open-bot/db/testing";
import { decodeCursor } from "@open-bot/domain";
import { decryptSecret } from "@open-bot/domain/server";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EVENT_ERRORS, subscriptionId } from "./service";
import {
  callback,
  CLIENT,
  eventsHarness,
  OWNER,
  SECRET,
  subscription,
} from "../../testing/chatgpt-events";

const url = testDatabaseServer();
const HOUR = 3600_000;

/** Subscribing, refreshing, unsubscribing, and the ways a subscription ends. */
describe.skipIf(!url)("ChatGPT event subscriptions", () => {
  const harness = eventsHarness(url);
  const { db, receiver, devices, log } = harness;

  beforeAll(() => harness.setup());
  beforeEach(() => harness.reset());
  afterAll(() => harness.teardown());

  const rows = () => db.select().from(chatgptEventSubscriptions);

  it("subscribes once the callback echoes a signed, single-use challenge, keeping the secret sealed", async () => {
    const events = await harness.service();
    const before = Date.now();
    const outcome = await events.subscribe(subscription());

    expect(receiver.received).toHaveLength(1);
    const [challenge] = receiver.received;
    expect(challenge!.json).toEqual({ type: "verification", challenge: expect.any(String) });
    expect(challenge!.verified).toBe(true);
    expect(challenge!.path).toBe("/webhook/mcp-events/abc");
    expect(challenge!.headers["webhook-id"]).toMatch(/^msg_verification_[0-9a-f]{24}$/);
    const id = subscriptionId(subscription());
    expect(challenge!.headers["x-mcp-subscription-id"]).toBe(id);

    if (!("result" in outcome)) throw new Error(JSON.stringify(outcome));
    expect(outcome.result).toMatchObject({ id, truncated: false });
    expect(outcome.result).not.toHaveProperty("deliveryStatus");
    expect(decodeCursor(outcome.result.cursor!)).not.toBeNull();
    // ChatGPT asks for no lifetime: a day.
    const lifetime = Date.parse(outcome.result.refreshBefore!) - before;
    expect(lifetime).toBeGreaterThan(24 * HOUR - 5_000);
    expect(lifetime).toBeLessThanOrEqual(24 * HOUR + 5_000);

    const [row] = await rows();
    expect(row).toMatchObject({ id, clientId: CLIENT, userId: OWNER, event: "run_finished" });
    expect(row!.secretEncrypted).not.toContain(SECRET.slice(6, 20));
    expect(decryptSecret(row!.secretEncrypted, harness.ctx.env.ENCRYPTION_KEY)).toBe(SECRET);
  });

  it("refreshes in place without another challenge, reporting how deliveries are going", async () => {
    const events = await harness.service();
    const first = await events.subscribe(subscription());
    await db
      .update(chatgptEventSubscriptions)
      .set({ lastError: "http_5xx", failedSince: new Date("2026-12-06T08:00:00Z") });
    const again = await events.subscribe(subscription({ ttlMs: 10 * 24 * HOUR }));

    expect(receiver.received).toHaveLength(1);
    if (!("result" in first) || !("result" in again)) throw new Error("subscribe failed");
    expect(again.result.id).toBe(first.result.id);
    expect(again.result.deliveryStatus).toEqual({
      active: true,
      lastDeliveryAt: null,
      lastError: "http_5xx",
      failedSince: "2026-12-06T08:00:00.000Z",
    });
    // Asked for ten days, granted at most one.
    expect(Date.parse(again.result.refreshBefore!) - Date.now()).toBeLessThanOrEqual(24 * HOUR);
    expect(await rows()).toHaveLength(1);
  });

  it("trusts a callback this client already proved for another event, and no other client's", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    await events.subscribe(subscription({ name: "approval_requested" }));
    expect(receiver.received).toHaveLength(1);
    expect(await rows()).toHaveLength(2);
  });

  it("refuses a callback that doesn't echo the challenge, or fails, and keeps nothing", async () => {
    const events = await harness.service();
    receiver.answerWith(() => ({ status: 200, body: JSON.stringify({ challenge: "not-it" }) }));
    expect(await events.subscribe(subscription())).toEqual({
      error: {
        code: EVENT_ERRORS.callbackEndpoint,
        message: "The callback didn't pass verification.",
        data: { reason: "challenge_failed" },
      },
    });
    receiver.answerWith(() => ({ status: 503 }));
    expect(await events.subscribe(subscription())).toMatchObject({
      error: { code: -32027, data: { reason: "http_5xx" } },
    });
    expect(await rows()).toEqual([]);
  });

  it("refuses what MCP Events says to refuse, before calling anything", async () => {
    const events = await harness.service();
    const code = async (input: Parameters<typeof subscription>[0]) => {
      const outcome = await events.subscribe(subscription(input));
      return "error" in outcome ? outcome.error.code : null;
    };
    expect(await code({ name: "cap_reached" })).toBe(EVENT_ERRORS.notFound);
    expect(await code({ delivery: { mode: "push", url: callback(), secret: SECRET } })).toBe(
      EVENT_ERRORS.unsupported,
    );
    expect(await code({ arguments: { teammate: "Ada" } })).toBe(EVENT_ERRORS.invalidParams);
    expect(await code({ arguments: { teammates: ["Nobody"] } })).toBe(EVENT_ERRORS.invalidParams);
    expect(await code({ delivery: { url: callback(), secret: "whsec_c2hvcnQ=" } })).toBe(
      EVENT_ERRORS.invalidParams,
    );
    expect(await code({ cursor: "made-up" })).toBe(EVENT_ERRORS.invalidParams);
    for (const bad of [
      "http://connectors.api.openai.com/webhook/mcp-events/abc",
      "https://example.com/webhook",
      "https://connectors.api.openai.com:8443/webhook",
      "https://user:pass@connectors.api.openai.com/webhook",
      "https://169.254.169.254/latest/meta-data",
    ])
      expect(await code({ delivery: { url: bad, secret: SECRET } })).toBe(
        EVENT_ERRORS.invalidParams,
      );
    expect(receiver.received).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("names teammates by id or by name, in any case, as one subscription", async () => {
    const events = await harness.service();
    await events.subscribe(subscription({ arguments: { teammates: ["ada", harness.team.rex] } }));
    const [row] = await rows();
    expect(row!.teammateIds).toEqual([harness.team.ada, harness.team.rex].sort());
  });

  it("unsubscribes by key; pending events no other subscription carries go to your devices", async () => {
    const events = await harness.service({ retryDelaysMs: [HOUR] });
    await events.subscribe(subscription());
    // ChatGPT takes nothing now, so the event waits for a retry.
    receiver.answerWith(() => ({ status: 503 }));
    const failed = receiver.next((request) => request.json.type === undefined);
    await harness.notify("run_finished", { title: "Ada finished", teammateId: harness.team.ada });
    await failed;
    await events.queue.drain();
    expect(devices).toEqual([]);

    const key = { ...subscription(), delivery: { url: callback() } };
    expect(await events.unsubscribe(key)).toEqual({ result: {} });
    expect(devices.map((event) => event.title)).toEqual(["Ada finished"]);
    expect(await rows()).toEqual([]);
    expect(await db.select().from(chatgptEventDeliveries)).toEqual([]);
    expect(await events.unsubscribe(key)).toMatchObject({
      error: { code: EVENT_ERRORS.notFound },
    });
  });

  it("ends a subscription that lapses, with a warning, and gives its pending events to your devices", async () => {
    const events = await harness.service({ retryDelaysMs: [HOUR] });
    await events.subscribe(subscription());
    receiver.answerWith(() => ({ status: 503 }));
    const failed = receiver.next((request) => request.json.type === undefined);
    await harness.notify("run_finished", { title: "Rex finished", teammateId: harness.team.rex });
    await failed;
    await events.queue.drain();

    await db.update(chatgptEventSubscriptions).set({ refreshBefore: new Date(Date.now() - 1_000) });
    // Two at once, as the lapse timer and Disconnect's prune can: your devices hear it once.
    await Promise.all([events.sweep(), events.sweep()]);
    expect(log.warn).toHaveBeenCalledWith(
      "a ChatGPT event subscription lapsed without a refresh",
      expect.objectContaining({ subscription: subscriptionId(subscription()) }),
    );
    expect(await rows()).toEqual([]);
    expect(devices.map((event) => event.title)).toEqual(["Rex finished"]);
  });

  it("stops at once when ChatGPT loses access, and ends its subscriptions on prune", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    await db.delete(oauthProviderConsent).where(eq(oauthProviderConsent.clientId, CLIENT));

    // Before anything prunes: the event goes to your devices, never to ChatGPT.
    await harness.notify("run_finished", { title: "After Disconnect" });
    await harness.deviceAlert("After Disconnect");
    expect(receiver.events()).toEqual([]);

    expect(await events.prune()).toBe(1);
    expect(await rows()).toEqual([]);
    const terminated = receiver.received.at(-1)!;
    expect(terminated.json).toEqual({
      type: "terminated",
      error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } },
    });
    expect(terminated.verified).toBe(true);
    expect(await events.prune()).toBe(0);
  });

  it("refuses more than 50 subscriptions for one ChatGPT client", async () => {
    const events = await harness.service();
    await db.insert(chatgptEventSubscriptions).values(
      Array.from({ length: 50 }, (_, i) => ({
        id: `sub_${i}`,
        clientId: CLIENT,
        userId: OWNER,
        event: "run_finished" as const,
        arguments: { i },
        callbackUrl: callback(`old-${i}`),
        secretEncrypted: "sealed",
        refreshBefore: new Date(Date.now() + HOUR),
      })),
    );
    expect(await events.subscribe(subscription())).toMatchObject({
      error: { code: EVENT_ERRORS.resourceExhausted, data: { max: 50 } },
    });
    expect(receiver.received).toEqual([]);
  });

  it("subscribes again from scratch once the old row has lapsed", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    await db.update(chatgptEventSubscriptions).set({ refreshBefore: sql`now() - interval '1 s'` });
    const outcome = await events.subscribe(subscription());
    expect(outcome).toMatchObject({ result: { truncated: false } });
    expect(outcome).not.toHaveProperty("result.deliveryStatus");
    // The lapsed subscription proved nothing: a second challenge.
    expect(
      receiver.received.filter((request) => request.json.type === "verification"),
    ).toHaveLength(2);
  });
});

describe.skipIf(!url)("ChatGPT callbacks never follow a redirect", () => {
  const harness = eventsHarness(url);
  beforeAll(() => harness.setup());
  afterAll(() => harness.teardown());

  it("takes a redirect as a failed answer, sending nothing to where it points", async () => {
    await harness.reset();
    const events = await harness.service();
    harness.receiver.answerWith(() => ({
      status: 307,
      headers: { location: "http://169.254.169.254/latest/meta-data" },
    }));
    expect(await events.subscribe(subscription())).toMatchObject({
      error: { code: -32027, data: { reason: "http_4xx" } },
    });
    expect(harness.receiver.received).toHaveLength(1);
  });
});
