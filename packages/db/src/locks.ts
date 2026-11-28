import { sql } from "drizzle-orm";
import type pg from "pg";
import type { Tx } from "./queryable";

/**
 * Every Postgres advisory lock the apps take, by what it protects. Postgres has one key space for
 * them, so each key is named here, never inline. The web app and the worker deploy at different
 * times and must still exclude each other: never change a key that has shipped.
 *
 * A number is used as the key itself; a string is hashed with `hashtextextended(key, 0)`; a
 * `{ hashtext }` key is hashed with `hashtext`, for a lock that shipped that way.
 */
export const LOCKS = {
  /**
   * Who is on the team and who leads: creating a teammate, archiving one and choosing the lead.
   * Take it before any other lock (`lockUntilCommit` takes numbers first).
   */
  team: 78123401,
  /**
   * One uploaded file: writing it, accepting a message that carries it, and cleaning it up. Cleanup
   * rechecks each candidate under this lock before deleting its file.
   */
  upload: (path: string) => path,
  /** Picking a connection name nobody has yet (names are unique). */
  connectionNames: "connection_names",
  /**
   * One sign-in setup at a time per provider: only one client can be the current one. It shipped
   * hashed with `hashtext`, so it stays that way.
   */
  oauthClients: (provider: string): LegacyKey => ({ hashtext: `oauth_clients:${provider}` }),
  /**
   * One teammate's memory, or the memory every teammate shares. Its key changed once, with the
   * teammate's scope name, in the migration (0035) that also renamed the column every memory write
   * touches: a web app or worker still taking the old key can't write memory on a migrated database,
   * and this one can't before it, so the two never write memory at the same time.
   */
  memory: (scope: `teammate:${string}` | "shared") => scope,
  /** One screen's input, held across botd calls (a session lock, see `withTryLock`). */
  screen: (screenId: string) => `screen:${screenId}`,
  /** One model log retention sweep at a time, across workers (a session lock). */
  modelLogRetention: "model_log_retention",
  /** Which of a teammate's chats is its main chat: choosing, handing on or making one. */
  mainChat: (teammateId: string) => `main_chat:${teammateId}`,
  /**
   * The order of the task board: every write that sets a task's column or place takes it, so two
   * tasks added or moved at once never read the same neighbours and share a place.
   */
  taskBoard: "task_board",
} as const;

/** A key hashed with `hashtext`, as a lock that shipped before `hashtextextended` was the rule. */
export type LegacyKey = { readonly hashtext: string };
export type LockKey = string | number | LegacyKey;

/** The lock's key as SQL and as a `pg` query with its one parameter. */
function keyOf(key: LockKey) {
  if (typeof key === "number") return { sql: sql`${key}::bigint`, text: "$1::bigint", value: key };
  if (typeof key === "string")
    return { sql: sql`hashtextextended(${key}, 0)`, text: "hashtextextended($1, 0)", value: key };
  return { sql: sql`hashtext(${key.hashtext})`, text: "hashtext($1)", value: key.hashtext };
}

/** Numbers first, then strings, then legacy keys, in order, so two holders can't deadlock. */
function ordered(keys: readonly LockKey[]): LockKey[] {
  const numbers = new Set<number>();
  const strings = new Set<string>();
  const legacy = new Set<string>();
  for (const key of keys) {
    if (typeof key === "number") numbers.add(key);
    else if (typeof key === "string") strings.add(key);
    else legacy.add(key.hashtext);
  }
  return [
    ...[...numbers].sort((a, b) => a - b),
    ...[...strings].sort(),
    ...[...legacy].sort().map((hashtext) => ({ hashtext })),
  ];
}

/**
 * Hold these locks until the transaction ends. Takes a Drizzle transaction, or a `pg` client that
 * is inside `begin` (for code that still runs raw SQL); outside a transaction it would hold nothing.
 */
export async function lockUntilCommit(
  tx: Tx | pg.ClientBase,
  ...keys: readonly LockKey[]
): Promise<void> {
  for (const key of ordered(keys)) {
    const lock = keyOf(key);
    if ("execute" in tx) await tx.execute(sql`select pg_advisory_xact_lock(${lock.sql})`);
    else await tx.query(`select pg_advisory_xact_lock(${lock.text})`, [lock.value]);
  }
}

/**
 * Run `action` holding a session lock, without a transaction open meanwhile (so it can span slow
 * calls to other services). When someone else holds it, waits up to `waitMs` for them to let go
 * (by default not at all), then throws `busy()`.
 */
export async function withTryLock<T>(
  pool: pg.Pool,
  key: string,
  busy: () => Error,
  action: () => Promise<T>,
  { waitMs = 0 }: { waitMs?: number } = {},
): Promise<T> {
  const client = await pool.connect();
  let locked: boolean;
  try {
    locked = waitMs > 0 ? await lockWithin(client, key, waitMs) : await tryLock(client, key);
  } catch (error) {
    // A connection whose lock can't be accounted for is closed, not reused: that lets the lock go.
    client.release(error as Error);
    throw error;
  }
  if (!locked) {
    client.release();
    throw busy();
  }
  try {
    return await action();
  } finally {
    await unlockAndRelease(client, key);
  }
}

async function unlockAndRelease(client: pg.PoolClient, key: string): Promise<void> {
  try {
    await client.query("select pg_advisory_unlock(hashtextextended($1, 0))", [key]);
  } catch (error) {
    // Closing the connection lets the lock go.
    client.release(error as Error);
    throw error;
  }
  client.release();
}

async function tryLock(client: pg.PoolClient, key: string): Promise<boolean> {
  const result = await client.query<{ locked: boolean }>(
    "select pg_try_advisory_lock(hashtextextended($1, 0)) as locked",
    [key],
  );
  return result.rows[0]!.locked;
}

/** Postgres gave up waiting for a lock (`lock_timeout`). */
const LOCK_NOT_AVAILABLE = "55P03";

/**
 * Waits up to `ms` for the session lock. The wait's limit is set for one transaction only, so the
 * pooled connection keeps no setting; the lock outlives that transaction, as session locks do.
 * Postgres queues waiters, so they get the lock in the order they asked.
 */
async function lockWithin(client: pg.PoolClient, key: string, ms: number): Promise<boolean> {
  await client.query("begin");
  try {
    await client.query("select set_config('lock_timeout', $1, true)", [`${Math.ceil(ms)}ms`]);
    await client.query("select pg_advisory_lock(hashtextextended($1, 0))", [key]);
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return false;
    throw error;
  }
}
