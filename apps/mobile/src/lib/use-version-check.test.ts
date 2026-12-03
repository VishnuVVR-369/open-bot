import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  /** What listens for the app coming to the front or leaving it. */
  appState: new Set<(state: string) => void>(),
  /** The effect's cleanup, as React keeps it. */
  cleanup: null as null | (() => void),
}));
vi.mock("react", () => ({
  // Runs the effect as React does when its dependencies change: the last one is cleaned up first.
  useEffect: (effect: () => void | (() => void)) => {
    phone.cleanup?.();
    phone.cleanup = effect() ?? null;
  },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      phone.appState.add(listener);
      return { remove: () => void phone.appState.delete(listener) };
    },
  },
}));
vi.mock("./config", () => ({ APP_URL: "https://open-bot.test" }));

type Hooks = typeof import("./use-version-check");
type VersionCheck = typeof import("./version-check");

let hooks: Hooks;
let check: VersionCheck;
/** What reached the server, and what it answers. */
const reached: { url: string; headers: Record<string, string> }[] = [];
let answer: () => Response | Promise<Response>;

const refusal = () =>
  new Response("{}", {
    status: 426,
    headers: { [MOBILE_API_HEADER]: String(MOBILE_API_VERSION + 1) },
  });
/** The app moves to the front, or away. */
const appBecomes = async (state: "active" | "background" | "inactive") => {
  for (const listener of [...phone.appState]) listener(state);
  await new Promise((done) => setTimeout(done, 0));
};

beforeEach(async () => {
  vi.resetModules();
  phone.appState.clear();
  phone.cleanup = null;
  reached.length = 0;
  answer = refusal;
  vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
    reached.push({ url, headers: init.headers });
    return answer();
  });
  check = await import("./version-check");
  hooks = await import("./use-version-check");
});
afterEach(() => {
  phone.cleanup?.();
  vi.unstubAllGlobals();
});

/** The server refused this build, as a request of the app's found out. */
async function refused() {
  await check
    .checked(async () => refusal())()
    .catch(() => {});
  expect(hooks.useVersionMismatch()).toEqual({
    app: MOBILE_API_VERSION,
    server: MOBILE_API_VERSION + 1,
  });
}

describe("asking again when you come back to the app", () => {
  it("asks nothing while the server takes this build", async () => {
    hooks.useCheckVersionOnReturn(false);
    expect(phone.appState.size).toBe(0);
    await appBecomes("active");
    expect(reached).toEqual([]);
  });

  it("asks once each time the app comes to the front, and at no other time", async () => {
    await refused();
    hooks.useCheckVersionOnReturn(true);
    // Mounting the screen asks nothing: no loop, no timer.
    await new Promise((done) => setTimeout(done, 50));
    expect(reached).toEqual([]);
    await appBecomes("background");
    await appBecomes("inactive");
    expect(reached).toEqual([]);

    await appBecomes("active");
    // One request, to the route that needs no session, with this build's number and no cookie.
    expect(reached).toEqual([
      {
        url: "https://open-bot.test/api/mobile/version",
        headers: { [MOBILE_API_HEADER]: String(MOBILE_API_VERSION) },
      },
    ]);
    expect(hooks.useVersionMismatch()).not.toBeNull();

    await appBecomes("background");
    await appBecomes("active");
    expect(reached).toHaveLength(2);
  });

  it("lets the app back in once the server takes this build, and stops asking", async () => {
    await refused();
    hooks.useCheckVersionOnReturn(true);
    answer = () => new Response(JSON.stringify({ version: MOBILE_API_VERSION }), { status: 200 });
    await appBecomes("active");
    expect(hooks.useVersionMismatch()).toBeNull();
    // The root layout renders again with the state it reads.
    hooks.useCheckVersionOnReturn(false);
    await appBecomes("active");
    expect(reached).toHaveLength(1);
  });

  it("keeps the update screen when it comes back offline", async () => {
    await refused();
    hooks.useCheckVersionOnReturn(true);
    answer = () => Promise.reject(new TypeError("Network request failed"));
    await appBecomes("active");
    expect(hooks.useVersionMismatch()).not.toBeNull();
    expect(await hooks.askServerAgain()).toBe("unreachable");
  });
});
