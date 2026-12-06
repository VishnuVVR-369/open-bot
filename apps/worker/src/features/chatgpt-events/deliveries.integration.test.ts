import { randomUUID } from "node:crypto";
import {
  chatgptEventDeliveries,
  chatgptEventSubscriptions,
  notifications,
  oauthProviderConsent,
} from "@open-bot/db";
import { testDatabaseServer } from "@open-bot/db/testing";
import { encodeCursor, START_CURSOR } from "@open-bot/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notificationEvent } from "../notifications";
import { subscriptionId } from "./service";
import { callback, eventsHarness, subscription, type Received } from "../../testing/chatgpt-events";

const url = testDatabaseServer();
const HOUR = 3600_000;
const isEvent = (request: Received) => request.json.type === undefined;

/** Routing each notification to ChatGPT or your devices, and delivering it. */
describe.skipIf(!url)("ChatGPT event deliveries", () => {
  const harness = eventsHarness(url);
  const { db, receiver, devices, team } = harness;

  beforeAll(() => harness.setup());
  beforeEach(() => harness.reset());
  afterAll(() => harness.teardown());

  const deliveryRows = () => db.select().from(chatgptEventDeliveries);

  it("delivers each event signed, as plain text with the ids tools take, and your devices stay quiet", async () => {
    const events = await harness.service();
    await events.subscribe(subscription({ name: "approval_requested" }));
    const approvalId = randomUUID();
    const arrived = receiver.next(isEvent);
    await harness.notify("approval", {
      title: "Ada needs your approval",
      body: "Buy **the flight** for [$420](https://example.com)",
      teammateId: team.ada,
      approvalId,
      approvalKind: "purchase",
    });
    const event = await arrived;
    await events.queue.drain();

    const [notification] = await db.select().from(notifications);
    const [delivery] = await deliveryRows();
    expect(event.verified).toBe(true);
    expect(event.path).toBe("/webhook/mcp-events/abc");
    expect(event.headers["webhook-id"]).toBe(`msg_${delivery!.id.replaceAll("-", "")}`);
    expect(event.headers["x-mcp-subscription-id"]).toBe(
      subscriptionId(subscription({ name: "approval_requested" })),
    );
    expect(event.json).toEqual({
      eventId: notification!.id,
      name: "approval_requested",
      timestamp: notification!.createdAt.toISOString(),
      data: {
        text: "Ada needs your approval: Buy the flight for $420",
        title: "Ada needs your approval",
        body: "Buy the flight for $420",
        notificationId: notification!.id,
        teammateId: team.ada,
        teammateName: "Ada",
        chatId: null,
        runId: null,
        url: "https://openbot.example/approvals",
        approvalId,
        approvalKind: "purchase",
      },
      cursor: expect.stringMatching(/^n1_\d+_/),
    });
    expect(delivery).toMatchObject({ status: "delivered", attempts: 0 });
    const [sub] = await db.select().from(chatgptEventSubscriptions);
    expect(sub!.lastDeliveryAt).not.toBeNull();
    expect(devices).toEqual([]);
  });

  it("tells your devices about what no live subscription covers, and ChatGPT nothing", async () => {
    const events = await harness.service();
    await events.subscribe(
      subscription({ name: "approval_requested", arguments: { teammates: ["Ada"] } }),
    );
    await harness.notify("run_finished", { title: "Another event", teammateId: team.ada });
    await harness.notify("approval", { title: "Another teammate", teammateId: team.rex });
    await harness.notify("approval", { title: "No teammate" });
    await harness.notify("cap_reached", { title: "Not offered" });
    await Promise.all(
      ["Another event", "Another teammate", "No teammate", "Not offered"].map((title) =>
        harness.deviceAlert(title),
      ),
    );
    await events.queue.drain();
    expect(receiver.events()).toEqual([]);
    expect(await deliveryRows()).toEqual([]);
  });

  it("retries a failed delivery with the same webhook-id until it lands", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    let failures = 2;
    receiver.answerWith((request) =>
      isEvent(request) && failures-- > 0 ? { status: 503 } : undefined,
    );
    const third = receiver.next(() => receiver.events().length === 3);
    await harness.notify("run_finished", { title: "Ada finished", teammateId: team.ada });
    await third;
    await events.queue.drain();

    const ids = new Set(receiver.events().map((request) => request.headers["webhook-id"]));
    expect(ids.size).toBe(1);
    expect(receiver.events().every((request) => request.verified)).toBe(true);
    expect(await deliveryRows()).toMatchObject([{ status: "delivered", attempts: 2 }]);
    const [sub] = await db.select().from(chatgptEventSubscriptions);
    expect(sub).toMatchObject({ lastError: null, failedSince: null });
    expect(devices).toEqual([]);
  });

  it("gives up after the last retry and tells your devices instead", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    receiver.answerWith((request) => (isEvent(request) ? { status: 502 } : undefined));
    await harness.notify("run_finished", { title: "Never reached", teammateId: team.ada });
    const alert = await harness.deviceAlert("Never reached");

    expect(alert).toMatchObject({ kind: "run_finished", teammateId: team.ada });
    // The first attempt and one per retry delay.
    expect(receiver.events()).toHaveLength(3);
    expect(await deliveryRows()).toMatchObject([{ status: "failed", attempts: 2 }]);
    const [sub] = await db.select().from(chatgptEventSubscriptions);
    expect(sub!.lastError).toBe("http_5xx");
    expect(sub!.failedSince).not.toBeNull();
    const refreshed = await events.subscribe(subscription());
    expect(refreshed).toMatchObject({
      result: { deliveryStatus: { active: true, lastError: "http_5xx" } },
    });
  });

  it.each([410, 413])("doesn't retry a %i, and tells your devices", async (status) => {
    const events = await harness.service();
    await events.subscribe(subscription());
    receiver.answerWith((request) => (isEvent(request) ? { status } : undefined));
    await harness.notify("run_finished", { title: `Refused ${status}` });
    await harness.deviceAlert(`Refused ${status}`);
    expect(receiver.events()).toHaveLength(1);
    expect(await deliveryRows()).toMatchObject([{ status: "failed", attempts: 0 }]);
  });

  it("never sends an event bigger than 256 KiB, and tells your devices", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    // Made without the notification event, so only the oversized delivery below carries it.
    const [notification] = await db
      .insert(notifications)
      .values({ kind: "run_finished", title: "Too big", body: "" })
      .returning();
    await db.insert(chatgptEventDeliveries).values({
      subscriptionId: subscriptionId(subscription()),
      notificationId: notification!.id,
      data: { text: "x".repeat(300 * 1024) } as never,
      fallback: true,
    });
    await events.queue.drain();
    expect(receiver.events()).toEqual([]);
    expect(devices.map((event) => event.title)).toEqual(["Too big"]);
    expect(await deliveryRows()).toMatchObject([{ status: "failed" }]);
  });

  it("resumes pending deliveries after a restart, with the same webhook-id", async () => {
    const before = await harness.service({ retryDelaysMs: [HOUR] });
    await before.subscribe(subscription());
    receiver.answerWith((request) => (isEvent(request) ? { status: 503 } : undefined));
    const failed = receiver.next(isEvent);
    await harness.notify("run_finished", { title: "Across a restart" });
    const first = await failed;
    await before.queue.drain();
    await before.stop();

    // The retry is due, and ChatGPT is back.
    receiver.answerWith(() => undefined);
    await db.update(chatgptEventDeliveries).set({ nextAttemptAt: sql`now()` });
    const resent = receiver.next((request) => isEvent(request) && request !== first);
    const after = await harness.service();
    const second = await resent;
    await after.queue.drain();

    expect(second.headers["webhook-id"]).toBe(first.headers["webhook-id"]);
    expect(second.verified).toBe(true);
    expect(await deliveryRows()).toMatchObject([{ status: "delivered", attempts: 1 }]);
    expect(devices).toEqual([]);
  });

  it("replays what a new subscription missed from its cursor, oldest first", async () => {
    const events = await harness.service();
    const watching = await events.subscribe(
      subscription({
        name: "teammate_message",
        delivery: { url: callback("m"), secret: subscription().delivery.secret },
      }),
    );
    if (!("result" in watching)) throw new Error("subscribe failed");
    for (const title of ["First", "Second", "Third"]) {
      await harness.notify("run_finished", { title });
      await harness.deviceAlert(title);
    }
    await events.queue.drain();

    const outcome = await events.subscribe(subscription({ cursor: watching.result.cursor }));
    await events.queue.drain();
    expect(outcome).toMatchObject({ result: { truncated: false } });
    const replayed = receiver
      .events()
      .filter((request) => request.path === "/webhook/mcp-events/abc")
      .map((request) => (request.json.data as { title: string }).title);
    expect(replayed).toEqual(["First", "Second", "Third"]);
  });

  it("replays at most the newest 20, says so, and never sends a replay to your devices", async () => {
    const events = await harness.service();
    const titles = Array.from({ length: 22 }, (_, i) => `Event ${i}`);
    for (const title of titles) await harness.notify("run_finished", { title });
    await Promise.all(titles.map((title) => harness.deviceAlert(title)));
    receiver.answerWith((request) => (isEvent(request) ? { status: 410 } : undefined));

    const outcome = await events.subscribe(subscription({ cursor: encodeCursor(START_CURSOR) }));
    await events.queue.drain();
    expect(outcome).toMatchObject({ result: { truncated: true } });
    expect(
      receiver.events().map((request) => (request.json.data as { title: string }).title),
    ).toEqual(titles.slice(2));
    // Your devices had each once, when it happened.
    expect(devices).toHaveLength(22);
  });

  it("keeps your devices quiet while another subscription still delivers the event", async () => {
    const events = await harness.service();
    await events.subscribe(
      subscription({ delivery: { url: callback("a"), secret: subscription().delivery.secret } }),
    );
    await events.subscribe(
      subscription({ delivery: { url: callback("b"), secret: subscription().delivery.secret } }),
    );
    receiver.answerWith((request) =>
      isEvent(request) && request.path.endsWith("/a") ? { status: 410 } : undefined,
    );
    const delivered = receiver.next((request) => isEvent(request) && request.path.endsWith("/b"));
    await harness.notify("run_finished", { title: "Two listeners" });
    await delivered;
    await events.queue.drain();
    expect(devices).toEqual([]);
  });

  it.each(["lapsed", "lost the owner's consent"])(
    "sends nothing more to a subscription that %s; ending it gives the event to your devices",
    async (how) => {
      const events = await harness.service({ retryDelaysMs: [HOUR] });
      await events.subscribe(subscription());
      receiver.answerWith((request) => (isEvent(request) ? { status: 503 } : undefined));
      const failed = receiver.next(isEvent);
      await harness.notify("run_finished", { title: "Held back" });
      await failed;
      await events.queue.drain();

      receiver.answerWith(() => undefined);
      if (how === "lapsed")
        await db
          .update(chatgptEventSubscriptions)
          .set({ refreshBefore: new Date(Date.now() - 1_000) });
      else await db.delete(oauthProviderConsent);
      // The retry is due.
      await db.update(chatgptEventDeliveries).set({ nextAttemptAt: sql`now()` });
      await events.queue.drain();
      expect(receiver.events()).toHaveLength(1);

      await events.sweep();
      await harness.deviceAlert("Held back");
      expect(devices).toHaveLength(1);
      expect(receiver.events()).toHaveLength(1);
    },
  );

  it("gives each event a cursor past itself, so subscribing again from it replays nothing heard", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    const arrived = receiver.next(isEvent);
    await harness.notify("run_finished", { title: "Heard once" });
    const event = await arrived;
    await events.queue.drain();

    // The subscription lapses, and ChatGPT subscribes again from the cursor it last heard.
    await db.update(chatgptEventSubscriptions).set({ refreshBefore: sql`now() - interval '1 s'` });
    const outcome = await events.subscribe(subscription({ cursor: event.json.cursor as string }));
    await events.queue.drain();
    expect(outcome).toMatchObject({ result: { truncated: false } });
    expect(receiver.events()).toHaveLength(1);
    expect(await deliveryRows()).toEqual([]);
  });

  it("on stop, finishes only the attempt in flight and leaves the rest for the next start", async () => {
    const events = await harness.service();
    await events.subscribe(subscription());
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    receiver.answerWith(async (request) => {
      if (isEvent(request)) await held;
      return undefined;
    });
    // Three events due at once, queued without the notification event.
    const made = await db
      .insert(notifications)
      .values(
        ["One", "Two", "Three"].map((title) => ({
          kind: "run_finished" as const,
          title,
          body: "",
        })),
      )
      .returning();
    await db.insert(chatgptEventDeliveries).values(
      made.map((row) => ({
        subscriptionId: subscriptionId(subscription()),
        notificationId: row.id,
        data: { text: row.title } as never,
        fallback: true,
      })),
    );
    const first = receiver.next(isEvent);
    events.queue.kick();
    await first;

    const stopped = events.stop();
    release();
    await stopped;
    expect(receiver.events()).toHaveLength(1);
    expect((await deliveryRows()).map((row) => row.status).sort()).toEqual([
      "delivered",
      "pending",
      "pending",
    ]);
  });

  it.each(["unsubscribes", "loses the owner's consent", "loses consent before any prune"])(
    "sends nothing more of what the send loop already picked up once the subscription %s",
    async (how) => {
      const events = await harness.service();
      await events.subscribe(subscription());
      const holds = new Map<string, () => void>();
      const held = (title: string) => new Promise<void>((resolve) => holds.set(title, resolve));
      const releaseC = held("C");
      const releaseA = held("A");
      receiver.answerWith(async (request) => {
        const title = isEvent(request) ? (request.json.data as { title: string }).title : "";
        if (title === "C") await releaseC;
        if (title === "A") await releaseA;
        return undefined;
      });
      const titled = (title: string) =>
        receiver.next(
          (request) => isEvent(request) && (request.json.data as { title: string }).title === title,
        );
      const route = async (title: string) => {
        const [made] = await db
          .insert(notifications)
          .values({ kind: "run_finished", title, body: "" })
          .returning();
        await events.queue.route(notificationEvent(made!));
      };

      // C is in flight, so A and B queue behind it and the next look picks up both.
      const sentC = titled("C");
      await route("C");
      await sentC;
      await route("A");
      await route("B");
      const sentA = titled("A");
      holds.get("C")!();
      await sentA;

      if (how === "loses consent before any prune") {
        await db.delete(oauthProviderConsent);
        holds.get("A")!();
        await events.queue.drain();
        // B waits for the prune that ends the subscription, which gives it to your devices.
        expect(devices).toEqual([]);
        await events.prune();
        expect(
          receiver.events().map((request) => (request.json.data as { title: string }).title),
        ).toEqual(["C", "A"]);
        expect(devices.map((event) => event.title)).toEqual(["B"]);
        return;
      }
      const waiting = new Promise<void>((resolve) =>
        harness.log.info.mockImplementation((message: string) => {
          if (message === "waiting for a ChatGPT event delivery in flight") resolve();
        }),
      );
      let ended: Promise<unknown>;
      if (how === "unsubscribes")
        ended = events.unsubscribe({ ...subscription(), delivery: { url: callback() } });
      else {
        await db.delete(oauthProviderConsent);
        ended = events.prune();
      }
      await waiting;
      holds.get("A")!();
      await ended;
      await events.queue.drain();
      harness.log.info.mockImplementation(() => undefined);

      // A was on its way before the end: ChatGPT has it. B goes to your devices only.
      expect(
        receiver.events().map((request) => (request.json.data as { title: string }).title),
      ).toEqual(["C", "A"]);
      expect(devices.map((event) => event.title)).toEqual(["B"]);
    },
  );

  it("queues an event once when it is made while its subscription is being made", async () => {
    const events = await harness.service();
    const [made] = await db
      .insert(notifications)
      .values({ kind: "run_finished", title: "Made meanwhile", body: "" })
      .returning();
    // The new subscription's replay queues it, as one your devices had...
    await events.subscribe(subscription({ cursor: encodeCursor(START_CURSOR) }));
    // ...and the notification's own routing, reaching the subscription just made, queues it too.
    await events.queue.route(notificationEvent(made!));
    await events.queue.drain();

    expect(receiver.events()).toHaveLength(1);
    // Your devices never had it, so it falls back to them should it fail.
    expect(await deliveryRows()).toMatchObject([{ notificationId: made!.id, fallback: true }]);
    expect(devices).toEqual([]);
  });
});
