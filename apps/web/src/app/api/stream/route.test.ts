import { EventEmitter } from "node:events";
import { MOBILE_API_HEADER, MOBILE_API_VERSION } from "@open-bot/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Imported once, up front: loading the route is slow when the machine is busy, and a test's own
// time should only be the stream. The mocks below are hoisted above this import.
import { GET } from "./route";

/**
 * A stand-in for the server's realtime hub. Its Postgres connection answers when the test says,
 * and `waiting` settles once a request is waiting for it.
 */
function standInHub() {
  let connected = () => {};
  let asked = () => {};
  const ready = new Promise<void>((resolve) => (connected = resolve));
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  const standIn = Object.assign(new EventEmitter(), {
    stopping: false,
    shutdown: () => {
      standIn.stopping = true;
      standIn.emit("shutdown");
    },
    ensure: () => {
      asked();
      return ready;
    },
    connected: () => connected(),
    waiting,
  });
  return standIn;
}

const hub = vi.hoisted(() => ({ current: null as unknown }));
const current = () => hub.current as ReturnType<typeof standInHub>;

const sessionOrNull = vi.hoisted(() => vi.fn(async () => ({ user: { id: "owner" } })));
vi.mock("@/lib/server/session", () => ({ sessionOrNull }));
vi.mock("@/lib/server/auth-config", () => ({ TRUSTED_ORIGINS: ["http://app.test"] }));
vi.mock("@/lib/server/db", () => ({ db: {} }));
vi.mock("@/lib/server/realtime", () => ({
  get realtime() {
    return hub.current;
  },
}));

const request = () => new Request("http://app.test/api/stream");

describe("the event stream for the phone", () => {
  beforeEach(() => {
    hub.current = standInHub();
    sessionOrNull.mockClear();
  });

  const from = (version: number) =>
    new Request("http://app.test/api/stream", {
      headers: { [MOBILE_API_HEADER]: String(version) },
    });

  it("refuses a build that wasn't made for this server, before the session", async () => {
    for (const version of [MOBILE_API_VERSION - 1, MOBILE_API_VERSION + 1]) {
      const response = await GET(from(version));
      expect(response.status).toBe(426);
      expect(response.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
    }
    expect(sessionOrNull).not.toHaveBeenCalled();
  });

  it("opens for a build with this server's number, and for a tab, which says none", async () => {
    current().connected();
    for (const opened of [from(MOBILE_API_VERSION), request()]) {
      const response = await GET(opened);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
      await response.body?.cancel();
    }
  });
});

describe("the event stream while the server stops", () => {
  beforeEach(() => {
    hub.current = standInHub();
  });

  it("ends an open stream, telling the tab to come back soon", async () => {
    current().connected();
    const response = await GET(request());
    current().shutdown();
    expect(await response.text()).toMatch(/^event: ready\n.*\n\nretry: 1000\n\n$/);
    expect(current().listenerCount("shutdown")).toBe(0);
  });

  it("turns away a stream that was still waiting for Postgres when stopping began", async () => {
    const pending = GET(request());
    await current().waiting;
    current().shutdown();
    current().connected();
    const response = await pending;
    expect(response.headers.get("connection")).toBe("close");
    expect(current().listenerCount("shutdown")).toBe(0);
    expect(current().listenerCount("app")).toBe(0);
    expect(await response.text()).toBe("retry: 1000\n\n");
  });

  it("turns away new streams once stopping", async () => {
    current().shutdown();
    const response = await GET(request());
    expect(await response.text()).toBe("retry: 1000\n\n");
  });
});
