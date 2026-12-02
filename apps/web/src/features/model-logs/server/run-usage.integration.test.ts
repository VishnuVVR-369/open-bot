import { randomUUID } from "node:crypto";
import type { ApiClient, ChatData } from "@open-bot/api";
import type { RunUsage } from "@open-bot/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { apiHarness, apiTestUrl } from "@/test/api/harness";
import { LogSeed } from "@/test/api/model-logs";
import { owned } from "@/test/api/seed";

// Each reply's footer, Settings' monthly usage and the API key spend count usage the same way:
// from the model requests the worker logged, plus the API key cost of requests whose logs were
// lost (a gap).

/** A request's tokens, as a footer sums them. */
const tokens = (mode: { input: number; output: number }) => mode.input + mode.output;
type Tokens = { input: number; cached: number; output: number };

describe.skipIf(!apiTestUrl)("usage from the model logs, through the API", () => {
  const harness = apiHarness();
  const { ids, database, answers } = harness;
  let api: ApiClient;
  let seed: LogSeed;
  // Recent enough to be this month, whenever the test runs (Settings counts this UTC month).
  const now = new Date(Date.now() - 1_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  // The runs ran a minute ago.
  const ran = new Date(Math.max(now.getTime() - 60_000, monthStart.getTime()));
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 12));
  const run = {
    logged: randomUUID(),
    estimated: randomUUID(),
    beforeTurns: randomUUID(),
    none: randomUUID(),
    lastMonth: randomUUID(),
  };
  // A run on the key: two requests, priced each on its own.
  const loggedRequests = [
    { input: 8_000, cached: 0, output: 400, cost: 20_000 },
    { input: 9_000, cached: 8_000, output: 100, cost: 3_800 },
  ];
  // A run whose request was cut off before its usage: estimated.
  const estimatedRequest = { input: 4_000, cached: 0, output: 500, cost: 13_000 };
  // A run whose last turn has no run_turns row: its requests are found through the run itself.
  const lastTurnRequest = { input: 2_000, cached: 0, output: 20, cost: 4_200 };
  // A run deleted since it ran: only its requests are left.
  const deleted = { input: 1_000, cached: 0, output: 10, cost: 2_100 };
  // Last month's run, on the key.
  const lastMonthRequest = { input: 3_000, cached: 0, output: 30, cost: 6_300 };
  // API key requests lost after they finished, priced in their gap.
  const gapCost = 7_000;

  beforeAll(async () => {
    api = harness.api;
    seed = new LogSeed(database);
    const s = await import("@open-bot/db");
    const db = database.db;
    const row = (
      id: string,
      at: Date,
      thread: string | null = null,
      turn: string | null = null,
    ) => ({
      id,
      chatId: ids.chat,
      ...owned(ids.teammate),
      trigger: "user" as const,
      prompt: "Go",
      status: "completed" as const,
      codexThreadId: thread,
      codexTurnId: turn,
      createdAt: at,
      startedAt: at,
      completedAt: at,
    });
    await db
      .insert(s.runs)
      .values([
        row(run.beforeTurns, ran, "th-last", "tu-last"),
        row(run.logged, ran),
        row(run.estimated, ran),
        row(run.none, now),
        row(run.lastMonth, lastMonth),
      ]);
    const turn = async (runId: string, thread: string, turnId: string, at: Date) =>
      db.insert(s.runTurns).values({
        runId,
        codexThreadId: thread,
        codexTurnId: turnId,
        accessMode: "api_key",
        startedAt: at,
      });
    await turn(run.logged, "th-logged", "tu-logged", ran);
    await turn(run.estimated, "th-estimated", "tu-estimated", ran);
    await turn(run.lastMonth, "th-last-month", "tu-last-month", lastMonth);
    const request = (
      thread: string,
      turnId: string,
      at: Date,
      tokens: Tokens & { cost: number },
      usageEstimated = false,
    ) =>
      seed.request({
        threadId: thread,
        turnId,
        teammateId: ids.teammate,
        route: "api",
        at,
        tokens,
        costMicros: tokens.cost,
        usageEstimated,
      });
    for (const logged of loggedRequests) await request("th-logged", "tu-logged", ran, logged);
    await request("th-estimated", "tu-estimated", ran, estimatedRequest, true);
    await request("th-last", "tu-last", now, lastTurnRequest);
    await request("th-gone", "tu-gone", ran, deleted);
    await request("th-last-month", "tu-last-month", lastMonth, lastMonthRequest);
    // The memory AI's requests are no teammate's run, and use their own key.
    await seed.request({
      threadId: null,
      turnId: null,
      source: "memory",
      route: null,
      at: now,
      tokens: { input: 99_000, cached: 0, output: 9_000 },
      costMicros: 0,
    });
    await db.insert(s.modelLogGaps).values({
      firstAt: now,
      lastAt: now,
      requests: 1,
      apiRequests: 1,
      apiCostMicros: gapCost,
      reason: "the database refused it",
    });
  });

  async function footers(): Promise<Record<string, RunUsage | null>> {
    const chat = await api.chats.get({ chatId: ids.chat });
    return Object.fromEntries(
      chat.entries.flatMap((entry: ChatData["entries"][number]) =>
        entry.type === "run" ? [[entry.run.id, entry.run.usage]] : [],
      ),
    );
  }

  const footer = (request: Tokens & { cost: number }, estimated = false) => ({
    tokens: tokens(request),
    costMicros: request.cost,
    estimated,
  });

  it("shows a run's usage from its requests", async () => {
    const usage = await footers();
    expect(usage[run.logged]).toEqual({
      tokens: loggedRequests.reduce((sum, request) => sum + tokens(request), 0),
      costMicros: loggedRequests.reduce((sum, request) => sum + request.cost, 0),
      estimated: false,
    });
    // And says when that includes an estimate.
    expect(usage[run.estimated]).toEqual(footer(estimatedRequest, true));
    // Its last turn has no run_turns row: found through the run's own thread and turn.
    expect(usage[run.beforeTurns]).toEqual(footer(lastTurnRequest));
    expect(usage[run.none]).toBeNull();
  });

  /** This month's requests of the teammate's runs. */
  const thisMonth = [...loggedRequests, estimatedRequest, lastTurnRequest, deleted];

  it("counts each teammate's month once per run", async () => {
    const rows = await api.settings.usage();
    const sum = (key: "input" | "cached" | "output") =>
      thisMonth.reduce((total, request) => total + request[key], 0);
    expect(rows).toEqual([
      {
        teammateId: ids.teammate,
        // The logged run, the estimated one, the one found by its last turn, and the one deleted
        // since, by its turn; not last month's.
        runs: 4,
        inputTokens: sum("input"),
        cachedInputTokens: sum("cached"),
        outputTokens: sum("output"),
      },
    ]);
  });

  it("agrees across the footers, Settings and the cap", async () => {
    const usage = await footers();
    const shown = Object.values(usage).flatMap((value) => value ?? []);
    const [teammate] = await api.settings.usage();
    expect(teammate!.inputTokens + teammate!.outputTokens).toBe(
      shown.reduce((total, footer) => total + footer.tokens, 0) -
        // Last month's run has a footer, but isn't this month's.
        tokens(lastMonthRequest) +
        // No footer shows the run deleted since.
        tokens(deleted),
    );
    const access = await api.settings.modelAccess();
    expect(access.spendMicros).toBe(
      shown.reduce((total, footer) => total + footer.costMicros, 0) -
        lastMonthRequest.cost +
        deleted.cost +
        // The gap's priced requests.
        gapCost,
    );
  });

  it("shows why the worker says the fallback is off", async () => {
    expect((await api.settings.modelAccess()).fallbackOff).toBeNull();

    const status = await fetchStatus();
    try {
      for (const reason of ["logging_off", "logs_unsaved"] as const) {
        answers.set("/internal/status", {
          status: 200,
          body: { ...status, apiFallbackOff: reason },
        });
        expect((await api.settings.modelAccess()).fallbackOff).toBe(reason);
      }
      answers.set("/internal/status", { status: 200, body: { ...status, apiFallbackOff: null } });
      expect((await api.settings.modelAccess()).fallbackOff).toBeNull();
    } finally {
      answers.delete("/internal/status");
    }
  });

  /** The stand-in worker's status, as it answers by default. */
  async function fetchStatus(): Promise<Record<string, unknown>> {
    const { worker } = await import("@/lib/server/worker");
    return (await worker.status.get()) as Record<string, unknown>;
  }
});
