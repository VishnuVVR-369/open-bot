import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withTryLock } from "./locks";
import { testDatabase, testDatabaseServer } from "./testing";

const server = testDatabaseServer();
const database = testDatabase(server);
const { pool } = database;

class Busy extends Error {}
const busy = () => new Busy("busy");

/** Holds `key` from another connection until `release()` is called. */
async function holder(key: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const holding = new Promise<void>((resolve) => (held = resolve));
  const done = withTryLock(pool, key, busy, async () => {
    held();
    await released;
  });
  await holding;
  return { release, done };
}

/** Advisory locks in this database, held (`granted`) or waited for. */
const ADVISORY = `from pg_locks where locktype = 'advisory'
  and database = (select oid from pg_database where datname = current_database())`;

/** Settles once `count` connections in this database wait for an advisory lock. */
async function someoneWaits(count = 1) {
  for (;;) {
    const { rows } = await pool.query<{ waiting: number }>(
      `select count(*)::int as waiting ${ADVISORY} and not granted`,
    );
    if (rows[0]!.waiting >= count) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Ends the one backend that holds (or waits for) an advisory lock, as a database restart would. */
async function terminate(granted: boolean) {
  const { rows } = await pool.query<{ ended: boolean }>(
    `select pg_terminate_backend(pid) as ended ${ADVISORY} and granted = $1`,
    [granted],
  );
  expect(rows).toEqual([{ ended: true }]);
}

/** `lock_timeout` on every connection the pool has, taken out all at once. */
async function lockTimeouts() {
  const clients: pg.PoolClient[] = [];
  try {
    for (let i = 0; i < pool.totalCount; i++) clients.push(await pool.connect());
    return await Promise.all(
      clients.map(
        async (client) =>
          (await client.query<{ lock_timeout: string }>("show lock_timeout")).rows[0]!.lock_timeout,
      ),
    );
  } finally {
    for (const client of clients) client.release();
  }
}

describe.skipIf(!server)("withTryLock", () => {
  beforeAll(async () => {
    await database.create();
  });
  afterAll(async () => {
    await database.drop();
  });

  it("refuses at once when someone holds the lock and no wait is asked", async () => {
    const held = await holder("lock:refuse");
    await expect(withTryLock(pool, "lock:refuse", busy, async () => "ran")).rejects.toBeInstanceOf(
      Busy,
    );
    held.release();
    await held.done;
  });

  it("waits for the holder to let go, then runs", async () => {
    const held = await holder("lock:wait");
    const waiting = withTryLock(pool, "lock:wait", busy, async () => "ran", { waitMs: 10_000 });
    await someoneWaits();
    held.release();
    await held.done;
    await expect(waiting).resolves.toBe("ran");
    // It let go too.
    await expect(withTryLock(pool, "lock:wait", busy, async () => "again")).resolves.toBe("again");
  });

  it("refuses once the wait runs out, holding nothing and leaving no setting behind", async () => {
    const held = await holder("lock:timeout");
    await expect(
      withTryLock(pool, "lock:timeout", busy, async () => "ran", { waitMs: 100 }),
    ).rejects.toBeInstanceOf(Busy);
    held.release();
    await held.done;
    await expect(withTryLock(pool, "lock:timeout", busy, async () => "free")).resolves.toBe("free");
    expect(await lockTimeouts()).toEqual(Array(pool.totalCount).fill("0"));
  });

  it("lets go after an action that waited and then failed", async () => {
    const held = await holder("lock:fail");
    const failed = withTryLock(
      pool,
      "lock:fail",
      busy,
      async () => {
        throw new Error("failed");
      },
      { waitMs: 10_000 },
    );
    await someoneWaits();
    held.release();
    await held.done;
    await expect(failed).rejects.toThrow("failed");
    await expect(withTryLock(pool, "lock:fail", busy, async () => "free")).resolves.toBe("free");
  });

  it("gives the lock to waiters in the order they asked", async () => {
    const held = await holder("lock:order");
    const order: string[] = [];
    const wait = (name: string) =>
      withTryLock(pool, "lock:order", busy, async () => void order.push(name), { waitMs: 10_000 });
    const first = wait("first");
    await someoneWaits(1);
    const second = wait("second");
    await someoneWaits(2);
    held.release();
    await Promise.all([held.done, first, second]);
    expect(order).toEqual(["first", "second"]);
  });

  it("closes a holder's connection that can't let go, and the lock is free again", async () => {
    let connections = 0;
    const lost = withTryLock(pool, "lock:lost", busy, async () => {
      await terminate(true);
      connections = pool.totalCount;
      return "ran";
    });
    await expect(lost).rejects.toThrow();
    expect(pool.totalCount).toBeLessThan(connections);
    await expect(withTryLock(pool, "lock:lost", busy, async () => "free")).resolves.toBe("free");
  });

  it("keeps the action's error when it can't let go either, and reports that one", async () => {
    const unlockErrors: unknown[] = [];
    const failed = withTryLock(
      pool,
      "lock:both",
      busy,
      async () => {
        await terminate(true);
        throw new Error("the action failed");
      },
      { onUnlockError: (error) => unlockErrors.push(error) },
    );
    await expect(failed).rejects.toThrow("the action failed");
    expect(unlockErrors).toHaveLength(1);
    await expect(withTryLock(pool, "lock:both", busy, async () => "free")).resolves.toBe("free");
  });

  it("warns about a lock it can't let go when the caller doesn't listen for that", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const failed = withTryLock(pool, "lock:unheard", busy, async () => {
        await terminate(true);
        throw new Error("the action failed");
      });
      await expect(failed).rejects.toThrow("the action failed");
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        "closed a connection that could not let a lock go",
        expect.objectContaining({ error: expect.any(String) }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("throws what went wrong while waiting, not the failed rollback, and closes the connection", async () => {
    const held = await holder("lock:waiter-lost");
    const waiting = withTryLock(pool, "lock:waiter-lost", busy, async () => "ran", {
      waitMs: 10_000,
    });
    try {
      await someoneWaits();
      // Counted and listened to before the backend ends: the waiter can hear of it, and close its
      // connection, before terminate() is answered.
      const connections = pool.totalCount;
      // The database's own error (administrator command), never busy() or the rollback's.
      const lost = expect(waiting).rejects.toMatchObject({ code: "57P01" });
      await terminate(false);
      await lost;
      expect(pool.totalCount).toBeLessThan(connections);
    } finally {
      // Let go whatever happened above, or the suite's database can't be dropped.
      held.release();
      await held.done;
    }
    await expect(withTryLock(pool, "lock:waiter-lost", busy, async () => "free")).resolves.toBe(
      "free",
    );
  });
});
