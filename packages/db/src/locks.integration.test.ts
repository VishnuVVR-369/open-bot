import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

/** Settles once some connection in this database waits for an advisory lock. */
async function someoneWaits() {
  for (;;) {
    const { rows } = await pool.query<{ waiting: number }>(
      `select count(*)::int as waiting from pg_locks
       where locktype = 'advisory' and not granted
         and database = (select oid from pg_database where datname = current_database())`,
    );
    if (rows[0]!.waiting > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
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
    const failed = withTryLock(
      pool,
      "lock:fail",
      busy,
      async () => {
        throw new Error("failed");
      },
      { waitMs: 1_000 },
    );
    await expect(failed).rejects.toThrow("failed");
    await expect(withTryLock(pool, "lock:fail", busy, async () => "free")).resolves.toBe("free");
  });
});
