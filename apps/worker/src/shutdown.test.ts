import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "./context";
import type { Feature } from "./core/feature";
import { automationsFeature } from "./features/automations";
import { emailFeature } from "./features/email";
import { AccountActions, integrationsFeature } from "./features/integrations";
import { memoryFeature } from "./features/memory";
import { modelLogsFeature } from "./features/model-logs";
import { Runtime } from "./core/runtime";
import { telegramFeature } from "./features/telegram";
import { FcmService, notificationsFeature, PushService } from "./features/notifications";

/** A loop that does nothing: features here are only asked what they register. */
const loop = { start() {}, stop() {}, kick() {} };

/** The features index.ts starts, each with `<name>.start(runtime)`, by that name. */
const FEATURES: Record<string, Pick<Feature, "start">> = {
  automations: automationsFeature({ schedules: loop, triggers: loop, accountTriggers: loop }),
  emailJobs: emailFeature({ recover: async () => {}, sweep: async () => {} }, { warn() {} }),
  integrationJobs: integrationsFeature(
    { actions: { ...loop, idle: async () => {} }, access: { keepAlive: async () => {} } },
    { warn() {} },
  ),
  memoryJobs: memoryFeature(loop),
  modelLogs: modelLogsFeature(
    {
      start() {},
      stop: async () => {},
      on: () => undefined as never,
      off: () => undefined as never,
    },
    async () => {},
    { start() {}, stop: async () => {} },
  ),
  notifications: notificationsFeature({ push: loop, fcm: loop, runProgress: loop }),
  telegramPolling: telegramFeature({ start: async () => {}, stop() {} }, { error() {} }),
};

/** The names of the parts `feature` registers with the Runtime, in order, without starting any. */
async function partsOf(feature: Pick<Feature, "start">): Promise<string[]> {
  const names: string[] = [];
  const record = (name: string) => void names.push(name);
  await feature.start({
    add: record,
    start: async (name) => record(name),
    every: record,
    after: record,
  });
  return names;
}

const REGISTER = new Set(["start", "add", "every", "after"]);

/**
 * The order index.ts stops its parts in: the reverse of the order it registers them with the
 * Runtime, itself (`runtime.add("name", …)`) or through a feature it starts
 * (`<feature>.start(runtime)`), and stops it with `runtime.stop()`. Any other use of `runtime`
 * fails the test, since what it registers can't be seen, and so does a feature in FEATURES that
 * index.ts never starts.
 */
async function stopOrder(): Promise<string[]> {
  const file = path.join(import.meta.dirname, "index.ts");
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const steps: ({ part: string } | { feature: string })[] = [];
  const unknown: string[] = [];
  // Every use of the `runtime` binding must be one of the forms below; anything else (an alias,
  // `runtime["add"]`, passing it inside an object, ...) could register parts this can't see.
  const use = (id: ts.Identifier): void => {
    const parent = id.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === id) return;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === id &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    ) {
      const method = parent.name.text;
      const [first] = parent.parent.arguments;
      if (method === "stop") return;
      if (REGISTER.has(method) && first && ts.isStringLiteralLike(first)) {
        steps.push({ part: first.text });
        return;
      }
    }
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.length === 1 &&
      parent.arguments[0] === id &&
      ts.isPropertyAccessExpression(parent.expression) &&
      parent.expression.name.text === "start" &&
      ts.isIdentifier(parent.expression.expression)
    ) {
      steps.push({ feature: parent.expression.expression.text });
      return;
    }
    unknown.push(parent.getText(source));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "runtime") use(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(unknown, "uses of the runtime this test can't follow").toEqual([]);
  const started = steps.flatMap((step) => ("feature" in step ? [step.feature] : []));
  expect(started.toSorted(), "features index.ts starts").toEqual(Object.keys(FEATURES).toSorted());
  const names: string[] = [];
  for (const step of steps)
    names.push(...("part" in step ? [step.part] : await partsOf(FEATURES[step.feature]!)));
  expect(new Set(names).size).toBe(names.length);
  return names.reverse();
}

describe("shutdown order", async () => {
  const order = await stopOrder();
  const at = (name: string) => {
    expect(order).toContain(name);
    return order.indexOf(name);
  };

  // These pin the order of the stop calls, not that each part has finished all its work by then.
  it("drains account actions after the stop of everything that adds to them", () => {
    for (const producer of [
      "http server",
      "signal listener",
      "safety sweep",
      "computer lifecycle",
      "schedules",
      "triggers",
      "account triggers",
    ])
      expect(at(producer), producer).toBeLessThan(at("account actions"));
  });

  it("keeps notifications and what actions use running until account actions have drained", () => {
    for (const consumer of [
      "web push",
      "phone notifications",
      "telegram",
      "integrations",
      "codex",
      "database",
    ])
      expect(at(consumer), consumer).toBeGreaterThan(at("account actions"));
  });

  it("finishes the Codex messages the tap holds after Codex disconnects, before the writer", () => {
    expect(at("codex")).toBeLessThan(at("codex event tap"));
    expect(at("codex event tap")).toBeLessThan(at("model log writer"));
  });

  it("stops the retention sweep before the writer and the database", () => {
    expect(at("model log retention")).toBeLessThan(at("model log writer"));
    expect(at("model log retention")).toBeLessThan(at("database"));
  });

  it("drains the model proxy after its HTTP server, before its writer, before the database", () => {
    expect(at("http server")).toBeLessThan(at("model proxy"));
    expect(at("model proxy")).toBeLessThan(at("model log writer"));
    expect(at("model log writer")).toBeLessThan(at("database"));
  });

  it("announces the model logs the writer drains, before the database closes", () => {
    expect(at("model log writer")).toBeLessThan(at("model log announcer"));
    expect(at("model log announcer")).toBeLessThan(at("database"));
  });

  it("finishes the checks of a released screen while the computer and the database are still there", () => {
    for (const part of ["computer lifecycle", "computer", "database"])
      expect(at("takeover checks"), part).toBeLessThan(at(part));
  });

  it("pauses the computer before stopping the connections it pauses, and closes the database last", () => {
    for (const part of ["egress relay", "codex", "computer"])
      expect(at("computer lifecycle"), part).toBeLessThan(at(part));
    expect(order.at(-1)).toBe("database");
  });
});

/** What shutdown relies on: once stopped, a service holds no timers and hears no events. */
describe("stopping services", () => {
  const events = new EventEmitter();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const listeners = () =>
    events.eventNames().reduce((sum, name) => sum + events.listenerCount(name), 0);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    events.removeAllListeners();
  });

  it("announces the model logs the writer saves as it drains at shutdown", async () => {
    // The writer's last batch commits while it stops; announcing it takes a moment.
    const writer = Object.assign(new EventEmitter<{ written: [records: number] }>(), {
      start() {},
      stop: async () => {
        await Promise.resolve();
        writer.emit("written", 2);
      },
    });
    const announced: string[] = [];
    const announce = vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      announced.push("model logs");
    });
    const runtime = new Runtime(log);
    // Registered first, so it closes last, as in index.ts.
    runtime.add("database", () => announced.push("database closed"));
    // The retention sweep, started last, stops before the writer drains.
    const retention = { start() {}, stop: async () => void announced.push("sweep stopped") };
    await modelLogsFeature(writer, announce, retention).start(runtime);
    const stopped = runtime.stop();
    await vi.advanceTimersByTimeAsync(100);
    await stopped;
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announced).toEqual(["sweep stopped", "model logs", "database closed"]);
    expect(writer.listenerCount("written")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops web push", () => {
    const push = new PushService({ events, log } as unknown as Context);
    push.start();
    expect(listeners()).toBeGreaterThan(0);
    push.stop();
    expect(listeners()).toBe(0);
  });

  it("stops phone notifications", () => {
    const account = { project_id: "p", client_email: "e@p.test", private_key: "k" };
    const env = { FCM_SERVICE_ACCOUNT_JSON: JSON.stringify(account) };
    const fcm = new FcmService({ events, log, env } as unknown as Context);
    fcm.start();
    expect(listeners()).toBeGreaterThan(0);
    fcm.stop();
    expect(listeners()).toBe(0);
  });

  it("stops account actions' sweeps", async () => {
    // The first query fails, so the first sweep logs and ends without touching anything.
    const db = {
      update() {
        throw new Error("no database");
      },
    };
    const actions = new AccountActions(
      ...([{ events, log, db }, null, null, null, null] as unknown as ConstructorParameters<
        typeof AccountActions
      >),
    );
    actions.start();
    await vi.waitFor(() => expect(log.error).toHaveBeenCalled());
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(listeners()).toBeGreaterThan(0);
    actions.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(listeners()).toBe(0);
  });

  it("starts no sweep or poll for work that finishes after stopping", async () => {
    // A sweep is in flight when shutdown starts and has been asked to run again; its first query
    // answers only after stop(), and every later query finds nothing, so the sweep completes.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Each sweep starts by expiring old actions, so that query counts the sweeps.
    let sweeps = 0;
    // Drizzle's fluent builder: each step returns the query, which is awaited at the end.
    const query = (result: () => Promise<unknown>) => {
      const step = () => chain;
      const chain = {
        set: (values: { status?: string }) => {
          if (values.status === "expired" && sweeps++ === 0) result = () => held.then(() => []);
          return chain;
        },
        from: step,
        where: step,
        orderBy: step,
        limit: step,
        returning: step,
        then: (ok: (rows: unknown) => unknown, fail: (error: unknown) => unknown) =>
          result().then(ok, fail),
      };
      return chain;
    };
    const none = () => Promise.resolve([]);
    const update = vi.fn(() => query(none));
    const db = { update, select: () => query(none) };
    const actions = new AccountActions(
      ...([{ events, log, db }, null, null, null, null] as unknown as ConstructorParameters<
        typeof AccountActions
      >),
    );
    actions.start();
    actions.kick();
    actions.stop();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(sweeps).toBe(1);
    const updates = update.mock.calls.length;
    actions.kick();
    (actions as unknown as { schedulePoll(id: string, ms: number): void }).schedulePoll("a1", 10);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sweeps).toBe(1);
    expect(update).toHaveBeenCalledTimes(updates);
    expect(log.error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
