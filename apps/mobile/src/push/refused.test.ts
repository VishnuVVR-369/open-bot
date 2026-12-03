import { readFileSync } from "node:fs";
import path from "node:path";
import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Notifications on a build the server refuses, with the update screen in front. Everything the
 * app owns is real here (the hook, the handlers, the API client, the version check, the outbox);
 * only the phone and the network are stood in for: Notifee, FCM, storage, the router and `fetch`.
 */

const phone = vi.hoisted(() => ({
  /** What's in the notification shade, by id, as Notifee keeps it: showing an id replaces it. */
  tray: new Map<string, Shown>(),
  /** Notifee's foreground listener: with none, an action pressed while the app is in front is lost. */
  foreground: null as null | ((event: unknown) => Promise<void>),
  /** FCM's listener for a message that arrives while the app is in front. */
  message: null as null | ((message: { data?: Record<string, unknown> }) => Promise<void>),
  /** FCM gave the phone a new token. */
  tokenRefreshed: null as null | (() => void),
  token: "token-1",
  /** How often the app asked FCM for the token: once per try at registering it. */
  tokenAsked: 0,
  /** The notification Android says opened the app, or brought it back. */
  initial: null as unknown,
  /** The screens a notification opened. */
  opened: [] as string[],
  /** The router: the test below gives it the navigator's view of what is in front. */
  push: (_url: string): void => {},
  appState: new Set<(state: string) => void>(),
  network: null as null | ((state: { isConnected: boolean; isInternetReachable: boolean }) => void),
  disk: new Map<string, string>(),
  /** The hook's effects, as React keeps them: each runs again only when what it depends on changed. */
  effects: [] as { deps: unknown[]; cleanup: void | (() => void) }[],
  /** Which of them the render in progress has reached. */
  effect: 0,
}));
interface Shown {
  id: string;
  title?: string;
  body?: string;
  data?: Record<string, string>;
  android?: { actions?: { pressAction: { id: string } }[]; timeoutAfter?: number };
}

/** The open-bot server, as the network shows it to the phone. */
const server = vi.hoisted(() => ({
  /** Whether it takes this build. */
  accepts: true,
  /** Every request that got to it, refused or not: the procedure, or the route. */
  reached: [] as string[],
  /** What the phone registered for pushes. */
  registered: [] as { token: string; registration: string }[],
}));

vi.mock("react", () => ({
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const kept = phone.effects[phone.effect];
    if (!kept || deps.some((dep, at) => !Object.is(dep, kept.deps[at]))) {
      kept?.cleanup?.();
      phone.effects[phone.effect] = { deps, cleanup: effect() };
    }
    phone.effect += 1;
  },
}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, listener: (state: string) => void) => {
      phone.appState.add(listener);
      return { remove: () => void phone.appState.delete(listener) };
    },
  },
}));
vi.mock("@notifee/react-native", () => ({
  default: {
    createChannels: async () => {},
    requestPermission: async () => {},
    getInitialNotification: async () => phone.initial,
    displayNotification: async (notification: Shown) => {
      phone.tray.set(notification.id, notification);
    },
    cancelNotification: async (id: string) => void phone.tray.delete(id),
    cancelAllNotifications: async () => phone.tray.clear(),
    onForegroundEvent: (listener: (event: unknown) => Promise<void>) => {
      phone.foreground = listener;
      return () => {
        phone.foreground = null;
      };
    },
  },
  AndroidImportance: { HIGH: 4, DEFAULT: 3, LOW: 2 },
  AndroidCategory: { MESSAGE: "msg" },
  AndroidStyle: { BIGTEXT: 1, MESSAGING: 3 },
  EventType: { PRESS: 1, ACTION_PRESS: 2 },
}));
vi.mock("./firebase", () => ({
  messaging: () => ({
    getMessaging: () => "messaging",
    getToken: async () => {
      phone.tokenAsked += 1;
      return phone.token;
    },
    onTokenRefresh: (_instance: unknown, listener: () => void) => {
      phone.tokenRefreshed = listener;
      return () => {
        phone.tokenRefreshed = null;
      };
    },
    onMessage: (_instance: unknown, listener: typeof phone.message) => {
      phone.message = listener;
      return () => {
        phone.message = null;
      };
    },
  }),
}));
vi.mock("expo-device", () => ({ modelName: "Pixel 9" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "11111111-1111-4111-8111-111111111111" }));
vi.mock("expo-network", () => ({
  addNetworkStateListener: (listener: typeof phone.network) => {
    phone.network = listener;
    return { remove: () => (phone.network = null) };
  },
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));
vi.mock("expo-router", () => ({ router: { push: (url: string) => phone.push(url) } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => phone.disk.get(key) ?? null,
    setItem: async (key: string, value: string) => void phone.disk.set(key, value),
    removeItem: async (key: string) => void phone.disk.delete(key),
  },
}));
vi.mock("../lib/outbox-files", () => ({
  keepOutboxFile: async (clientId: string, index: number) => `kept/${clientId}/${index}`,
  removeOutboxFiles: () => {},
  removeAllOutboxFiles: () => {},
  pruneOutboxFiles: () => {},
}));
vi.mock("../../modules/run-progress", () => ({
  default: {
    registration: (sessionId: string) => `reg-${sessionId}`,
    setVisibleChat: () => {},
    handle: () => {},
    endRun: () => {},
    reset: () => {},
  },
}));
// The session's cookie comes from the keystore, and the server's address from the build.
vi.mock("../lib/auth", async () => {
  const { mobileApiHeaders } = await import("@open-bot/api");
  return { requestHeaders: async () => ({ ...mobileApiHeaders(), cookie: "session=s1" }) };
});
vi.mock("../lib/config", () => ({ APP_URL: "https://open-bot.test" }));
vi.mock("@/lib/phone-egress", () => ({ signOutsSettled: async () => {} }));
vi.mock("@/lib/realtime", () => ({ visibleChat: { get: () => null, subscribe: () => () => {} } }));
// Node doesn't know the app's `@/` paths: these are the app's own modules, as they are.
vi.mock("@/lib/api", () => vi.importActual("../lib/api"));
vi.mock("@/lib/query", () => vi.importActual("../lib/query"));
vi.mock("@/lib/outbox", () => vi.importActual("../lib/outbox"));
vi.mock("@/theme/colors", () => vi.importActual("../theme/colors"));

type Register = typeof import("./register");
type VersionCheck = typeof import("../lib/version-check");
type Outbox = typeof import("../lib/outbox");

let register: Register;
let check: VersionCheck;
let outbox: Outbox;
let warned: ReturnType<typeof vi.spyOn>;
let stopRendering: () => void;
/** Screens opened while the layout's last render still had the update screen in front. */
const openedWithUpdateScreenInFront: string[] = [];

/** The server's answer to a request: its refusal of this build, or what the procedure answers. */
async function serve(request: Request | string | URL): Promise<Response> {
  const url = new URL(request instanceof Request ? request.url : String(request));
  const route = url.pathname.replace(/^\/api\/(rpc\/)?/, "");
  server.reached.push(route);
  if (!server.accepts)
    return Response.json(
      { error: "This build is older than your open-bot server. Install the latest build." },
      { status: 426, headers: { [MOBILE_API_HEADER]: String(MOBILE_API_VERSION + 1) } },
    );
  const input =
    request instanceof Request && request.method === "POST"
      ? ((await request.json()) as { json?: unknown }).json
      : undefined;
  if (route === "push/registerDevice") {
    const { token, registration } = input as { token: string; registration: string };
    server.registered.push({ token, registration });
  }
  const output: Record<string, unknown> = {
    "push/registerDevice": { ok: true },
    "approvals/get": { status: "pending" },
    "approvals/decide": { status: "approved" },
    "chats/send": { id: "m1" },
    "mobile/version": { version: MOBILE_API_VERSION },
  };
  return Response.json(route === "mobile/version" ? output[route] : { json: output[route] });
}

/** Every promise and zero-delay timer the last step started has run. */
async function settled() {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((done) => setTimeout(done, 0));
}

/**
 * The root layout renders: signed in, with the update screen in front for as long as the version
 * check says the server refuses this build. It renders again whenever that changes.
 */
function render() {
  phone.effect = 0;
  register.usePushNotifications("s1", check.versionMismatch() !== null);
}

/** You sign out: React runs each effect's cleanup. */
function signOut() {
  for (const { cleanup } of phone.effects.splice(0)) cleanup?.();
}

/** You're signed in, and this phone is registered for pushes. */
async function signIn() {
  render();
  await vi.waitFor(() =>
    expect(server.registered).toEqual([{ token: "token-1", registration: "reg-s1" }]),
  );
  await settled();
}

/** A deploy changed the phone API: a request of the app's finds out, and the update screen shows. */
async function serverRefusesThisBuild() {
  server.accepts = false;
  await check
    .checked(serve)("https://open-bot.test/api/rpc/home/get")
    .catch(() => {});
  expect(check.versionMismatch()).toEqual({
    app: MOBILE_API_VERSION,
    server: MOBILE_API_VERSION + 1,
  });
  await settled();
  server.reached.length = 0;
}

/** The server takes this build again, and you come back to the app: it asks, and goes on. */
async function serverTakesThisBuild() {
  server.accepts = true;
  expect(
    await check.checkVersionAgain(() => serve("https://open-bot.test/api/mobile/version")),
  ).toBe("matched");
  await settled();
}

/** The worker's push arrives while the app is in front. Without a listener, FCM has nobody to give it to. */
async function pushArrives(data: Record<string, string>) {
  await phone.message?.({ data: { type: "notification", ...data } });
}

/** You do something to a notification in the shade while the app is in front. */
async function pressed(event: { type: 1 | 2; detail: Record<string, unknown> }) {
  await phone.foreground?.(event);
  await settled();
}

const appBecomes = async (state: "active" | "background") => {
  for (const listener of [...phone.appState]) listener(state);
  await settled();
};

const message = {
  tag: "run-1",
  kind: "run_finished",
  title: "Rex replied",
  body: "Which slot should I book?",
  chatId: "c1",
  teammateId: "rex",
  runId: "run-1",
  url: "/chats/c1",
};
const approval = {
  tag: "approval-a1",
  kind: "approval",
  title: "Rex wants to send an email",
  body: "To the landlord",
  approvalId: "a1",
  teammateId: "rex",
  url: "/approvals/a1",
};

// Loaded once: the app's modules hold one version check between them, as on the phone.
beforeAll(async () => {
  check = await import("../lib/version-check");
  outbox = await import("../lib/outbox");
  register = await import("./register");
});
beforeEach(() => {
  phone.tray.clear();
  phone.foreground = phone.message = phone.tokenRefreshed = phone.network = null;
  phone.token = "token-1";
  phone.tokenAsked = 0;
  phone.initial = null;
  phone.opened.length = 0;
  openedWithUpdateScreenInFront.length = 0;
  phone.push = (url) => {
    phone.opened.push(url);
    // The navigator has the app's screens only once the layout rendered them.
    if (phone.effects[0]?.deps[1] !== false) openedWithUpdateScreenInFront.push(url);
  };
  phone.appState.clear();
  phone.disk.clear();
  server.accepts = true;
  server.reached.length = 0;
  server.registered.length = 0;
  vi.stubGlobal("fetch", serve);
  warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // As React does after the version check changes, and not at once: the navigator has the app's
  // screens back only some time after every listener has heard of it.
  stopRendering = check.subscribeVersionMismatch(() => void setTimeout(render, 0));
});
afterEach(async () => {
  // Signed out, and the next test's server takes this build again.
  stopRendering();
  signOut();
  server.accepts = true;
  await check.checkVersionAgain(() => serve("https://open-bot.test/api/mobile/version"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a notification's buttons, with the update screen in front", () => {
  it("keeps a reply you typed, and says why it wasn't sent", async () => {
    await signIn();
    await pushArrives(message);
    expect(phone.tray.get("run-1")?.android?.actions?.[0]?.pressAction.id).toBe("reply");
    await serverRefusesThisBuild();

    await pressed({
      type: 2,
      detail: {
        pressAction: { id: "reply" },
        input: "Book the 9am one",
        notification: phone.tray.get("run-1"),
      },
    });
    // The only copy of what you typed, in a notification of its own that stays.
    const kept = [...phone.tray.values()];
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      title: "Your reply wasn't sent: update the app",
      body: "Book the 9am one",
      data: { chatId: "c1", unsentReply: "true" },
    });
    expect(kept[0]!.id).not.toBe("run-1");
    expect(kept[0]!.android?.timeoutAfter).toBeUndefined();
    // Nothing left the phone, and nothing waits in the outbox to go without you.
    expect(server.reached).toEqual([]);
    expect(outbox.getOutbox().items).toEqual([]);
  });

  it("decides nothing when you press Approve, and says so", async () => {
    await signIn();
    await pushArrives(approval);
    expect(phone.tray.get("approval-a1")?.android?.actions?.map((a) => a.pressAction.id)).toEqual([
      "approve",
      "deny",
    ]);
    await serverRefusesThisBuild();

    for (const action of ["approve", "deny"]) {
      await pressed({
        type: 2,
        detail: { pressAction: { id: action }, notification: phone.tray.get("approval-a1") },
      });
      expect(phone.tray.get("approval-a1")).toMatchObject({
        title: "Not decided: update the app",
        body: "Open to see why.",
        data: { approvalId: "a1" },
      });
      // It stays until you open it: nothing was decided.
      expect(phone.tray.get("approval-a1")?.android?.timeoutAfter).toBeUndefined();
    }
    expect(server.reached).toEqual([]);
  });

  it("shows a push that arrives", async () => {
    await signIn();
    await serverRefusesThisBuild();
    await pushArrives(message);
    // An approval can't be checked first, so it's shown rather than dropped.
    await pushArrives(approval);
    expect([...phone.tray.keys()]).toEqual(["run-1", "approval-a1"]);
    expect(server.reached).toEqual([]);
  });
});

describe("what waits until the server takes this build", () => {
  it("registers no token while refused, and the latest one once the two match", async () => {
    await signIn();
    await serverRefusesThisBuild();
    const asked = phone.tokenAsked;

    // All that would register it again: a new token, the app back in front, the phone back online.
    phone.token = "token-2";
    phone.tokenRefreshed!();
    await appBecomes("background");
    await appBecomes("active");
    phone.network!({ isConnected: false, isInternetReachable: false });
    phone.network!({ isConnected: true, isInternetReachable: true });
    await settled();
    expect(phone.tokenAsked).toBe(asked);
    expect(server.reached).toEqual([]);
    expect(warned).not.toHaveBeenCalled();

    // No restart: the app that showed the update screen registers the token it has now.
    await serverTakesThisBuild();
    await vi.waitFor(() =>
      expect(server.registered).toEqual([
        { token: "token-1", registration: "reg-s1" },
        { token: "token-2", registration: "reg-s1" },
      ]),
    );
    expect(warned).not.toHaveBeenCalled();
  });

  it("gives up on a registration the server refused, and registers once the two match", async () => {
    // The app starts on a build the server already refuses: its registration is what finds out.
    server.accepts = false;
    render();
    await vi.waitFor(() => expect(check.versionMismatch()).not.toBeNull());
    await settled();
    expect(server.reached).toEqual(["push/registerDevice"]);
    // Not a failure to try again: nothing is logged as one, and the app back in front tries nothing.
    expect(warned).not.toHaveBeenCalled();
    await appBecomes("background");
    await appBecomes("active");
    expect(phone.tokenAsked).toBe(1);
    expect(server.reached).toEqual(["push/registerDevice"]);
    // The listeners are there all the same.
    expect(phone.foreground).not.toBeNull();
    expect(phone.message).not.toBeNull();

    await serverTakesThisBuild();
    await vi.waitFor(() =>
      expect(server.registered).toEqual([{ token: "token-1", registration: "reg-s1" }]),
    );
  });

  it("opens nothing from a notification while refused, and what you pressed once the two match", async () => {
    await signIn();
    await pushArrives(message);
    await pushArrives({ ...approval, approvalNeedsBiometric: "true" });
    await serverRefusesThisBuild();

    // Pressed in the shade with the update screen in front: a body, then a button that opens the app.
    await pressed({ type: 1, detail: { notification: phone.tray.get("run-1") } });
    await pressed({
      type: 2,
      detail: { pressAction: { id: "review" }, notification: phone.tray.get("approval-a1") },
    });
    // Android remembers the last one as what brought the app to the front.
    phone.initial = { notification: phone.tray.get("approval-a1"), pressAction: { id: "review" } };
    await appBecomes("background");
    await appBecomes("active");
    // The update screen stays in front.
    expect(phone.opened).toEqual([]);

    // Not forgotten as already opened: it opens now, once.
    await serverTakesThisBuild();
    expect(phone.opened).toEqual(["/approvals/a1"]);
    // Only once the app's screens are back: the navigator drops a screen opened before that.
    expect(openedWithUpdateScreenInFront).toEqual([]);
    await appBecomes("background");
    await appBecomes("active");
    expect(phone.opened).toEqual(["/approvals/a1"]);
  });

  it("opens a button pressed with the app in front once, not again when the app comes back", async () => {
    await signIn();
    const takeover = { id: "takeover-t1", data: { url: "/screens/b1?takeover=t1" } };
    await pressed({
      type: 2,
      detail: { pressAction: { id: "type-code" }, notification: takeover },
    });
    expect(phone.opened).toEqual(["/screens/b1?takeover=t1&code=1"]);
    phone.initial = { notification: takeover, pressAction: { id: "type-code" } };
    await appBecomes("background");
    await appBecomes("active");
    expect(phone.opened).toEqual(["/screens/b1?takeover=t1&code=1"]);
  });
});

describe("the root layout", () => {
  it("keeps notifications mounted for the whole sign-in, whatever the server says of this build", () => {
    // With the session switched off while the server refuses the build, Notifee and FCM have no
    // listener while the update screen is in front: a reply typed into a notification is lost.
    // The hook holds back what must wait (registering, opening screens) by itself, and is told
    // only whether the update screen is in front: until the navigator has left it, since it goes
    // back to the tabs then and drops a screen opened before that (seen on a device).
    const file = path.join(import.meta.dirname, "../app/_layout.tsx");
    const tree = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const mounted: string[][] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "usePushNotifications"
      )
        mounted.push(node.arguments.map((argument) => argument.getText(tree)));
      ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(mounted).toEqual([["session?.session.id ?? null", "updateScreen"]]);
  });
});
