import { isWorkerSignal, NOTIFY_CHANNELS, WORKER_SIGNALS } from "@open-bot/domain";
import { BOTD_SOCKETS, type LifecycleCapabilities } from "@open-bot/api/botd";
import { createDb, createPool, errorFields, ownerSettings } from "@open-bot/db";
import { ComputerLifecycle } from "./computer/lifecycle";
import { CodexManager } from "./codex/client";
import { BotdError, ComputerClient } from "./computer/client";
import { publishApp, type Context } from "./context";
import {
  createNotification,
  FcmService,
  nativeEgressPush,
  notificationsFeature,
  RunProgressService,
  PushService,
  runProgressStore,
} from "./features/notifications";
import { addComputerRow, databaseStore } from "./egress/store";
import { EgressDevices } from "./egress/devices";
import { EgressRelay } from "./egress/relay";
import { WakeController } from "./egress/wake";
import { env } from "./env";
import { createHttpServer } from "./http";
import { CodexAccountService } from "./features/codex-account";
import { FileService } from "./features/files";
import { RetryService } from "./runs/retries";
import { ChatService } from "./features/chat";
import { RunRequests } from "./runs/requests";
import { computerFiles, UploadService } from "./features/uploads";
import { TaskService } from "./features/tasks";
import { ConnectionService } from "./features/connections";
import { emailFeature, EmailService } from "./features/email";
import { SwarmService } from "./features/teamwork";
import { VaultService } from "./features/vault";
import { createLogger, errorMessage } from "./logger";
import { RunExecutor } from "./runs/executor";
import { ApprovalService } from "./features/approvals";
import { APPROVAL_OUTCOMES } from "./approval-outcomes";
import { ModelAccess } from "./features/model-access";
import {
  CodexEventTap,
  memoryRequestObserver,
  ModelLogRetention,
  ModelLogWriter,
  modelLogsFeature,
  modelLogSettler,
  ModelProxy,
} from "./features/model-logs";
import { currentRunId } from "./core/run-scope";
import { SessionRegistry } from "./runs/registry";
import {
  AccountTriggers,
  automationsFeature,
  ScheduleService,
  TriggerService,
} from "./features/automations";
import { ScreenOperationService } from "./features/screens";
import { MemoryCoordinator, memoryFeature } from "./features/memory";
import { SkillService } from "./features/skills";
import { TakeoverService } from "./features/screens";
import { TelegramService, telegramFeature } from "./features/telegram";
import { PageService } from "./features/pages";
import { ToolHandlers } from "./tools/handlers";
import { AreaService, TeammateService } from "./features/teammates";
import { Integrations } from "@open-bot/integrations/adapters";
import {
  AccountAccess,
  AccountActions,
  AccountTools,
  integrationsFeature,
} from "./features/integrations";
import { EventEmitter } from "node:events";
import { addSettingsRow, SettingsService } from "./features/settings";
import { signalHandlers } from "./core/feature";
import { Runtime } from "./core/runtime";
import { SignalListener } from "./signal-listener";

/** botd's lifecycle calls (lease, quiesce) give up after this. */
const CONTROL_CALL = { context: { timeoutMs: 10_000 } };
/** A wake's calls can wait this long; the wake's own signal usually ends them sooner. */
const WAKE_CALL_MS = 120_000;
const log = createLogger();
// A stray rejection should be logged, not take down every running task.
process.on("unhandledRejection", (reason) =>
  log.error("unhandled rejection", { error: errorMessage(reason) }),
);
// What runs until shutdown, which stops it all in reverse: the database goes last.
const runtime = new Runtime(log);
const pool = createPool(env.DATABASE_URL, {
  onIdleError: (error) => log.warn("database connection failed", errorFields(error)),
});
runtime.add("database", () => pool.end());
const db = createDb(pool);

// Single-row tables exist from the start.
await addSettingsRow(db);
await addComputerRow(db);

// Model requests, the Codex app-server stream and run turns are logged off their paths. The
// writer starts before Codex and memory so it stops after them: at shutdown the HTTP server stops
// taking requests, the proxy waits for the ones still running to be logged, Codex disconnects,
// the tap redacts and queues the messages it was still holding, and then the writer saves what
// is queued before the database closes.
const modelLogWriter = new ModelLogWriter(db, log.child("model-logs"));
const modelLogRetention = new ModelLogRetention(pool, log.child("model-log-retention"));
const modelLogs = modelLogsFeature(
  modelLogWriter,
  () => publishApp({ pool }, { type: "modelLogs" }),
  modelLogRetention,
);
await modelLogs.start(runtime);
const sessions = new SessionRegistry();
const codexEventTap = new CodexEventTap({ writer: modelLogWriter, runs: sessions, currentRunId });
runtime.add("codex event tap", () => codexEventTap.drain());
const modelProxy = new ModelProxy({
  env,
  runs: sessions,
  writer: modelLogWriter,
  log: log.child("model-proxy"),
});
// A finishing run waits, briefly, for its last requests to be saved: its usage is read from them.
const settleModelLogs = modelLogSettler(modelProxy, modelLogWriter, log.child("model-logs"));

const computer = new ComputerClient(env.BOTD_URL, env.BOTD_TOKEN, log.child("computer"));
runtime.add("computer", () => computer.stop());
const codex = new CodexManager(
  computer,
  env.HOST_CODEX_AUTH_FILE,
  env.HOST_CODEX_BIN,
  async () => {
    const row = await ownerSettings(db);
    return row?.chatgptAuthSource ?? "host";
  },
  log.child("codex"),
);
runtime.add("codex", () => codex.stop());
codex.wireTap = codexEventTap;
const ctx: Context = { env, db, pool, computer, codex, log, events: new EventEmitter() };

const memory = new MemoryCoordinator(ctx, memoryRequestObserver(modelLogWriter));
const memoryJobs = memoryFeature(memory);
await memoryJobs.start(runtime);
const approvals = new ApprovalService(ctx, sessions, APPROVAL_OUTCOMES);
const takeovers = new TakeoverService(ctx, sessions);
const screenOperations = new ScreenOperationService(ctx, takeovers);
await screenOperations.recover();
const schedules = new ScheduleService(ctx);
const skills = new SkillService(ctx);
const triggers = new TriggerService(ctx);
const tasks = new TaskService(ctx);
const push = new PushService(ctx);
const fcm = new FcmService(ctx);
const runProgress = new RunProgressService(
  ctx,
  fcm,
  (runId) => sessions.get(runId)?.progress() ?? null,
  runProgressStore(ctx.db),
);
const notifications = notificationsFeature({ push, fcm, runProgress });
const vault = new VaultService(ctx, approvals);
const swarms = new SwarmService(ctx, sessions);
// Files you attach, and files that arrive by email or Telegram.
const uploads = new UploadService(db, computerFiles(ctx), log.child("uploads"));
const email = new EmailService(ctx, approvals, sessions, uploads);
const emailJobs = emailFeature(email, log);
const teammateService = new TeammateService(
  ctx,
  schedules,
  skills,
  memory.store,
  async (teammate) => {
    await executor.syncWorkspace(teammate);
  },
);
const pages = new PageService(ctx);
const accountAccess = new AccountAccess(ctx);
const integrations = Integrations.create({ db: ctx.db, endpoints: accountAccess.store.endpoints });
runtime.add("integrations", () => integrations.stop());
const accountActions = new AccountActions(ctx, sessions, approvals, accountAccess, integrations);
const accountTools = new AccountTools(ctx, accountAccess, accountActions, integrations);
const integrationJobs = integrationsFeature(
  { actions: accountActions, access: accountAccess },
  log,
);
const accountTriggers = new AccountTriggers(ctx, accountAccess, triggers);
const automations = automationsFeature({ schedules, triggers, accountTriggers });
const tools = new ToolHandlers({
  ctx,
  approvals,
  takeovers,
  schedules,
  skills,
  triggers,
  tasks,
  vault,
  swarms,
  email,
  memory,
  teammates: teammateService,
  pages,
  accounts: accountTools,
});
const model = new ModelAccess(ctx, modelLogWriter);
const connections = new ConnectionService(ctx, accountTools, accountAccess.store, accountActions);
const executor = new RunExecutor(
  ctx,
  sessions,
  tools,
  approvals,
  takeovers,
  model,
  skills,
  connections,
  memory,
  accountAccess,
  settleModelLogs,
);
const egress = new EgressRelay({
  store: databaseStore(db),
  computerUrl: () => computer.wsUrl(BOTD_SOCKETS.egress),
  log: log.child("egress"),
  publish: () => void publishApp(ctx, { type: "computer" }),
});
const wake = new WakeController({
  now: Date.now,
  relay: egress,
  leasedScreens: () =>
    (computer.health?.screens ?? [])
      .filter((screen) => screen.state !== "paused" && screen.lease !== null)
      .map((screen) => screen.id),
  pushConfigured: () => fcm.configured,
  push: async (phone, stage, phoneMode) => {
    if (!phone.pushToken) return "failed";
    const results = await fcm.sendToTokens(
      [phone.pushToken],
      nativeEgressPush(stage, new Date(), phoneMode),
    );
    return results.get(phone.pushToken) ?? "failed";
  },
  phonesChanged: () => void egress.reloadPhones(),
  notifyUnanswered: () =>
    createNotification(ctx, {
      kind: "egress_unanswered",
      title: "Your phone didn't answer",
      body: "Open open-bot on it so teammates can browse.",
    }),
  publish: () => void publishApp(ctx, { type: "computer" }),
  log: log.child("wake"),
});
egress.setHooks({
  configExtras: () => wake.configExtras(),
  phoneStatus: (id) => wake.phoneStatus(id),
  waiting: () => wake.waiting(),
  onDemand: () => wake.demand(),
  onUnavailable: (id, reason, seq) => wake.unavailable(id, reason, seq),
  onAvailable: (id, seq) => wake.available(id, seq),
  onChange: () => wake.evaluate(),
});
const lifecycle = new ComputerLifecycle(
  env.COMPUTER_LIFECYCLE_ENABLED,
  {
    wake: async (owner, signal) => {
      // Liveness, capability and ensure calls are idempotent. User actions are never retried here.
      for (;;) {
        signal.throwIfAborted();
        // Each call waits as long as the wake does: the first one may be what wakes Railway's service.
        const call = { signal, context: { timeoutMs: WAKE_CALL_MS } };
        try {
          await computer.botd.healthz(undefined, call);
          let capabilities: LifecycleCapabilities;
          try {
            capabilities = await computer.botd.lifecycle.capabilities(undefined, call);
          } catch (error) {
            if (!(error instanceof BotdError && error.status === 404)) throw error;
            log.warn("Computer has no lifecycle capability; retaining eager connections");
            return false;
          }
          if (capabilities.version !== 1 || !capabilities.enabled) {
            log.warn("Computer lifecycle is disabled or incompatible; retaining eager connections");
            return false;
          }
          await computer.botd.lifecycle.lease({ owner, demand: 1 }, call);
          await computer.botd.lifecycle.ensure({ owner }, call);
          return true;
        } catch (error) {
          // A request botd refuses as such won't succeed by asking again.
          if (error instanceof BotdError && [400, 401, 403].includes(error.status)) throw error;
          await new Promise<void>((resolve, reject) => {
            const done = () => {
              signal.removeEventListener("abort", abort);
              resolve();
            };
            const timer = setTimeout(done, 500);
            const abort = () => {
              clearTimeout(timer);
              reject(signal.reason);
            };
            signal.addEventListener("abort", abort, { once: true });
          });
        }
      }
    },
    restore: async (signal) => {
      computer.start();
      await egress.resumeComputer();
      while (
        !computer.online ||
        !egress.computerConnected ||
        !computer.health?.egress.configured ||
        !computer.health.egress.tunnelConnected ||
        computer.health.egress.mode !== egress.currentMode ||
        computer.health.egress.agentOnline !== egress.status.agentOnline
      ) {
        signal.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await codex.resume(signal);
      signal.throwIfAborted();
      if (codex.status.account) {
        await codex.rateLimits(true).catch((error: unknown) =>
          log.warn("couldn't read the ChatGPT rate limits after waking", {
            error: errorMessage(error),
          }),
        );
        await skills.syncAll();
      }
      signal.throwIfAborted();
    },
    quiesce: async (owner) => {
      codex.setIdleIntent(true);
      try {
        await computer.botd.lifecycle.lease({ owner, demand: 0 }, CONTROL_CALL);
        await computer.botd.lifecycle.quiesce({ owner }, { context: { timeoutMs: 60_000 } });
        return true;
      } catch (error) {
        codex.setIdleIntent(false);
        // botd answers 409 while work is still running there, such as a download.
        if (error instanceof BotdError && error.status === 409) {
          log.info("computer stays awake: work is still running", { error: errorMessage(error) });
          return false;
        }
        throw error;
      }
    },
    pause: () => {
      codex.pause();
      computer.stop();
      egress.pauseComputer();
    },
    renew: async (owner, demand) => {
      await computer.botd.lifecycle.lease({ owner, demand }, CONTROL_CALL);
    },
    busy: () =>
      sessions.size > 0 || codex.status.login !== null || computer.heldScreens().length > 0,
    warn: (message, error) => log.warn(message, { error: errorMessage(error) }),
    changed: (status) => {
      log.info("computer lifecycle", {
        phase: status.phase,
        demand: status.demand,
        error: status.error,
      });
      void publishApp(ctx, { type: "computer" }).catch((error: unknown) =>
        log.warn("lifecycle status publish failed", { error: errorMessage(error) }),
      );
    },
  },
  env.COMPUTER_IDLE_MINUTES * 60_000,
);
codex.on("disconnected", () => lifecycle.connectionLost());
ctx.lifecycle = lifecycle;
computer.lifecycle = lifecycle;
codex.lifecycle = lifecycle;
if (lifecycle.enabled) egress.pauseComputer();

const telegram = new TelegramService(ctx, executor, approvals, uploads);
const telegramPolling = telegramFeature(telegram, log);

// What tells you about decisions starts before what makes them, so it still hears the last ones
// at shutdown (account actions expire approvals while they drain), and before recovery, so runs a
// restart interrupted take their progress notifications off your phones (the progress service
// also sends the ends still owed by runs that were over before the restart).
await notifications.start(runtime);
await executor.recover();
await executor.recoverSteers();

computer.on("health", () => void publishApp(ctx, { type: "computer" }));
computer.on("connected", () => {
  if (!lifecycle.enabled) {
    codex.start();
    executor.pump();
  }
});
codex.on("status", () => void publishApp(ctx, { type: "auth" }));
codex.on("status", (status) => {
  if (status.account && !lifecycle.enabled) executor.pump();
});
// Write the saved skills to the computer once Codex is reachable, so they're there after a rebuild.
let skillsSynced = false;
codex.on("status", (status) => {
  if (lifecycle.enabled || !status.connected || skillsSynced) return;
  skillsSynced = true;
  void skills.syncAll().catch((error: unknown) => {
    skillsSynced = false;
    log.warn("could not write the skills to the computer", { error: errorMessage(error) });
  });
});

if (!lifecycle.enabled) computer.start();
// Finishes takeovers a restart or a partly failed hand-back left behind.
const reconcileTakeovers = () =>
  void takeovers
    .reconcile()
    .catch((error: unknown) =>
      log.warn("takeover reconciliation deferred", { error: errorMessage(error) }),
    );
reconcileTakeovers();
runtime.every("takeover reconciliation", 30_000, reconcileTakeovers);
await runtime.start("egress relay", egress);
await telegramPolling.start(runtime);
// Account actions drain at shutdown, after everything that adds to them has stopped: the lifecycle
// (no run starts once it pauses Codex), schedules and triggers.
await integrationJobs.start(runtime);
// It pauses the computer's connections, egress's among them, so it stops first.
runtime.add("computer lifecycle", () => lifecycle.stop());
// Checks of a screen botd says you let go finish before that: they ask botd, then end takeovers in
// the database.
runtime.add("takeover checks", () => takeovers.stop());
computer.on("lease", () => wake.evaluate());
runtime.every("egress wake", 1_000, () => wake.evaluate());
await automations.start(runtime);
await emailJobs.start(runtime);

// One handler per signal, here or in the feature that answers it: a new `WorkerSignal` doesn't
// compile until it has one, and the worker doesn't start with two.
const onSignal = signalHandlers([automations, integrationJobs], {
  runs: () => executor.pump(),
  cancel: () =>
    void executor
      .processCancellations()
      .catch((error: unknown) => log.error("cancel failed", { error: errorMessage(error) })),
});
// Wake up on signals from the web server.
await runtime.start(
  "signal listener",
  new SignalListener({
    pool,
    channel: NOTIFY_CHANNELS.worker,
    onNotification: (payload) => {
      if (isWorkerSignal(payload)) onSignal[payload]();
    },
    // Signals sent while the connection was down were missed. Each one only asks to look again,
    // so all of them are answered now instead of waiting for the sweeps.
    onReconnect: () => {
      for (const signal of WORKER_SIGNALS) onSignal[signal]();
    },
    log: log.child("signals"),
  }),
);
// Catch anything queued while no one was listening.
runtime.every("safety sweep", 15_000, () => {
  executor.pump();
  void executor.processCancellations();
});
// Messages saved but never dispatched, like when the worker was down or crashed in between.
const reconcileDispatches = () =>
  void executor
    .reconcileDispatches()
    .catch((error: unknown) =>
      log.error("reconciling dispatches failed", { error: errorMessage(error) }),
    );
reconcileDispatches();
runtime.every("dispatch reconciliation", 30_000, reconcileDispatches);
// Attachments that never finished uploading, or that nothing ended up using.
runtime.every(
  "upload cleanup",
  10 * 60_000,
  () =>
    void uploads
      .cleanup()
      .catch((error: unknown) =>
        log.warn("cleaning up uploads failed", { error: errorMessage(error) }),
      ),
);

// Added here, not where it is made, so it drains as the HTTP server stops, before Codex and the
// writer do.
runtime.add("model proxy", () => modelProxy.drain());

const chats = new ChatService(ctx, (messageId) => executor.dispatchMessage(messageId));
const server = createHttpServer({
  ctx,
  teammates: teammateService,
  areas: new AreaService(ctx),
  chats,
  runRequests: new RunRequests(ctx, chats, memory.store, () => executor.processCancellations()),
  executor,
  model,
  retries: new RetryService(ctx),
  approvals,
  takeovers,
  screenOperations,
  files: new FileService(ctx, uploads),
  schedules,
  skills,
  triggers,
  accountTriggers,
  tasks,
  push,
  fcm,
  swarms,
  connections,
  email,
  telegram,
  egress,
  wake,
  uploads,
  pages,
  codexAccount: new CodexAccountService(ctx),
  egressDevices: new EgressDevices(ctx, egress),
  settings: new SettingsService(ctx, {
    modelLogRetentionChanged: () => modelLogRetention.kick(),
  }),
  vault,
  modelProxy,
});
server.listen(env.WORKER_PORT, () => log.info(`worker listening on :${env.WORKER_PORT}`));
runtime.add("http server", () => server.close());

async function shutdown(signal: string) {
  log.info(`received ${signal}, shutting down`);
  await runtime.stop();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
