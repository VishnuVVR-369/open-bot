import { randomUUID } from "node:crypto";
import type { CodexClient } from "@open-bot/agent";
import { teammates, teammateThreads, chats, runs } from "@open-bot/db";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import type { RunLane } from "@open-bot/domain";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Context } from "../context";
import { ensureThread, type ThreadSession } from "./session/threads";

const url = testDatabaseServer();
describe.skipIf(!url)("lane threads with Postgres", () => {
  const database = testDatabase(url);
  const { db } = database;
  const LANES: RunLane[] = ["chat", "inbox", `schedule:${randomUUID()}`, `trigger:${randomUUID()}`];
  const loaded = new Set<string>();
  const request = vi.fn(async () => ({ thread: { id: randomUUID() } }));
  const client = { request } as unknown as CodexClient;
  const sessions = new Map<RunLane, ThreadSession>();
  const session = (lane: RunLane) => sessions.get(lane)!;
  /** The Codex thread each lane's row names. */
  const saved = async () =>
    Object.fromEntries(
      (await db.select().from(teammateThreads)).map((row) => [row.lane, row.codexThreadId]),
    );

  beforeAll(async () => {
    await database.create();
    const [teammate] = await db
      .insert(teammates)
      .values({ name: "Scout", slug: "scout", role: "research", color: "#4f46e5" })
      .returning();
    const [chat] = await db
      .insert(chats)
      .values({ kind: "direct", title: "Scout", teammateId: teammate!.id, main: true })
      .returning();
    const ctx = {
      db,
      env: {},
      log: { warn: vi.fn() },
      codex: {
        isLoaded: (id: string) => loaded.has(id),
        markLoaded: (id: string) => loaded.add(id),
      },
    } as unknown as Context;
    for (const lane of LANES) {
      const [run] = await db
        .insert(runs)
        .values({
          chatId: chat!.id,
          teammateId: teammate!.id,
          trigger: "user",
          prompt: "Go",
          lane,
        })
        .returning();
      sessions.set(lane, {
        ctx,
        run: run!,
        teammate: teammate!,
        authMode: "plan",
        apiKey: null,
        agentsFile: "# Scout",
        memoryGeneration: "1:0:0",
        workspace: "/tmp/scout",
        services: {
          connections: async () => ({ key: "", config: {} }),
          tools: { specs: () => [] },
        },
      });
    }
    // Every lane has its thread before any case runs, so each case passes on its own too.
    for (const lane of LANES) await ensureThread(session(lane), client);
  });
  afterAll(() => database.drop());

  it("keeps one thread for each lane of a chat", async () => {
    const ids: string[] = [];
    for (const lane of LANES) ids.push(await ensureThread(session(lane), client));
    expect(new Set(ids).size).toBe(LANES.length);
    for (const [index, lane] of LANES.entries())
      expect(await ensureThread(session(lane), client)).toBe(ids[index]);
    expect(await saved()).toEqual(
      Object.fromEntries(LANES.map((lane, index) => [lane, ids[index]])),
    );
  });

  it.each(LANES.map((lane) => [lane.split(":")[0], lane] as const))(
    "resumes, forks and replaces the %s thread, leaving the other lanes' threads alone",
    async (_name, lane) => {
      const before = await saved();
      const own = before[lane]!;

      loaded.clear();
      expect(await ensureThread(session(lane), client)).toBe(own);
      expect(request).toHaveBeenLastCalledWith(
        "thread/resume",
        expect.objectContaining({ threadId: own }),
      );

      const changed = { ...session(lane), agentsFile: "# Scout\nNew instructions" };
      const forked = await ensureThread(changed, client);
      expect(forked).not.toBe(own);
      expect(request).toHaveBeenLastCalledWith(
        "thread/fork",
        expect.objectContaining({ threadId: own }),
      );
      expect(await saved()).toEqual({ ...before, [lane]: forked });

      const renewed = { ...changed, memoryGeneration: "2:0:0" };
      const fresh = await ensureThread(renewed, client);
      expect(fresh).not.toBe(forked);
      expect(request).toHaveBeenLastCalledWith("thread/start", expect.anything());
      expect(await saved()).toEqual({ ...before, [lane]: fresh });

      // The other lanes still continue the threads they had.
      sessions.set(lane, renewed);
      for (const other of LANES.filter((each) => each !== lane))
        expect(await ensureThread(session(other), client)).toBe(before[other]);
    },
  );
});
