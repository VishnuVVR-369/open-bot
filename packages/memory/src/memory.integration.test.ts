import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { fingerprint, MemoryService } from "./index";
import { MemoryAI, MemoryJobs, type MemoryAIConfig, type MemoryAIRequest } from "./jobs";
import { memoryInputSchema } from "@open-bot/domain";

const databaseServer = testDatabaseServer();
describe.skipIf(!databaseServer)("memory with real Postgres", () => {
  const database = testDatabase(databaseServer);
  const { pool, db } = database;
  const memory = new MemoryService(db);
  let teammate: string, peer: string, run: string, message: string, server: Server, url: string;
  let response: unknown = { data: [{ embedding: [1, 0, 0] }] };
  let requestCount = 0;
  let hold: (() => void) | undefined;
  const user = { kind: "user" as const };
  const input = (content: string, teammateId: string | null = teammate) =>
    memoryInputSchema.parse({ content, teammateId });
  const config = (): MemoryAIConfig => ({
    embeddingUrl: url,
    embeddingModel: "test",
    embeddingDimensions: 3,
    extractionUrl: url,
    extractionModel: "test",
    dailyRequestLimit: 100,
  });
  beforeAll(async () => {
    await database.create();
    server = createServer(async (req, res) => {
      requestCount++;
      for await (const _ of req) {
        void _;
      }
      if (hold)
        await new Promise<void>((resolve) => {
          hold = resolve;
        });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(response));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    url = `http://127.0.0.1:${address.port}`;
  }, 30000);
  beforeEach(async () => {
    await pool.query(
      "truncate memory_items,memory_generations,memory_forgotten,memory_usage,teammates cascade",
    );
    teammate = randomUUID();
    peer = randomUUID();
    message = randomUUID();
    run = randomUUID();
    const chat = randomUUID();
    await pool.query("insert into settings(id) values(1) on conflict do nothing");
    await pool.query("update settings set about_me='' where id=1");
    await pool.query(
      "insert into teammates(id,name,slug,role,color) values($1,'Tess','tess','assistant','#123456'),($2,'Peer','peer','assistant','#123456')",
      [teammate, peer],
    );
    await pool.query(
      "insert into chats(id,kind,title,teammate_id) values($1,'direct','Memory tests',$2)",
      [chat, teammate],
    );
    await pool.query(
      "insert into messages(id,chat_id,role,text) values($1,$2,'user','Please remember I prefer remote jobs.')",
      [message, chat],
    );
    await pool.query(
      "insert into runs(id,chat_id,teammate_id,trigger,prompt,message_id,status) values($1,$2,$3,'user','Please remember I prefer remote jobs.',$4,'completed')",
      [run, chat, teammate, message],
    );
    response = { data: [{ embedding: [1, 0, 0] }] };
    requestCount = 0;
    hold = undefined;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.drop();
  });

  it("saves atomically with source, revision, job and generation", async () => {
    const before = await memory.generation(teammate);
    const saved = await memory.save(input("Prefers remote roles"), user);
    expect(saved.revision).toBe(1);
    expect(await memory.history(saved.id, user)).toHaveLength(1);
    expect(
      (await pool.query("select * from memory_jobs where memory_id=$1", [saved.id])).rowCount,
    ).toBe(1);
    expect(await memory.generation(teammate)).not.toBe(before);
  });
  it("deduplicates retry and concurrent saves", async () => {
    const items = await Promise.all(
      Array.from({ length: 5 }, () => memory.save(input("Prefers remote roles"), user)),
    );
    expect(new Set(items.map((i) => i.id)).size).toBe(1);
    expect(items.filter((i) => i.saveOutcome === "created")).toHaveLength(1);
    expect(items.filter((i) => i.saveOutcome === "unchanged")).toHaveLength(4);
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(1);
  });
  it("answers a retried save under its client id with that memory, never a second one", async () => {
    const id = randomUUID();
    const first = await memory.save(input("Prefers remote roles"), user, { id });
    expect(first).toMatchObject({ id, saveOutcome: "created" });
    // The answer was lost, and the memory was edited elsewhere before the retry came.
    await memory.update({ ...first, content: "Prefers hybrid roles", expectedRevision: 1 }, user);
    const retried = await memory.save(input("Prefers remote roles"), user, { id });
    expect(retried).toMatchObject({
      id,
      saveOutcome: "created",
      content: "Prefers hybrid roles",
      revision: 2,
    });
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(1);
    // Two retries at once still add one.
    const twin = randomUUID();
    const twins = await Promise.all(
      [1, 2].map(() => memory.save(input("Lives in Berlin"), user, { id: twin })),
    );
    expect(twins.map((i) => i.id)).toEqual([twin, twin]);
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(2);
    // Forgotten before the retry: it says so instead of adding the old words again.
    await memory.forget({ id: twin, expectedRevision: 1 }, user);
    await expect(memory.save(input("Lives in Berlin"), user, { id: twin })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("saved, then forgotten"),
    });
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(1);
    // An id already naming another memory isn't a retry of this save.
    for (const reused of [input("Something else"), input("Prefers remote roles", null)])
      await expect(memory.save(reused, user, { id })).rejects.toMatchObject({
        status: 409,
        reason: "reused-id",
      });
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(1);
  });
  it("says an id is taken when another scope's save adds it at the same time", async () => {
    const id = randomUUID();
    // Another scope's save, adding this id, isn't committed yet: its scope lock isn't this one's.
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query(
        "insert into memory_items (id, teammate_id, content, fingerprint, source) values ($1, null, 'Likes tea', $2, '{}')",
        [id, fingerprint("Likes tea")],
      );
      const saving = memory.save(input("Likes tea"), user, { id }).catch((error: unknown) => error);
      // Wait until this save's insert waits on the other's row.
      for (;;) {
        const { rows } = await pool.query<{ waiting: number }>(
          "select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        );
        if (rows[0]!.waiting > 0) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
      await other.query("commit");
      expect(await saving).toMatchObject({ status: 409, reason: "reused-id" });
    } finally {
      // A failed run leaves it inside an aborted transaction: end it before the pool reuses it.
      await other.query("rollback").catch(() => undefined);
      other.release();
    }
    expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(0);
  });
  it("rejects one of two competing edits and preserves the winning revision", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    const results = await Promise.allSettled(
      ["Prefers hybrid roles", "Prefers local roles"].map((content) =>
        memory.update({ ...saved, content, expectedRevision: 1 }, user),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await memory.history(saved.id, user)).toHaveLength(2);
  });
  it("restores as a new revision", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    await memory.update({ ...saved, content: "Prefers hybrid roles", expectedRevision: 1 }, user);
    const restored = await memory.restore({ id: saved.id, expectedRevision: 2, revision: 1 });
    expect(restored.revision).toBe(3);
    expect(restored.content).toBe(saved.content);
  });
  it("scopes recall and cannot leak a peer's memory through IDs", async () => {
    const shared = await memory.save(input("Shared dietary preference", null), user);
    const own = await memory.save(input("Own dietary preference"), user);
    const privateItem = await memory.save(input("Peer dietary preference", peer), user);
    expect((await memory.recall(teammate, "dietary preference")).map((i) => i.id).sort()).toEqual(
      [own.id, shared.id].sort(),
    );
    await expect(
      memory.history(privateItem.id, { kind: "teammate", teammateId: teammate, runId: run }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      memory.forget(
        { id: privateItem.id, expectedRevision: 1 },
        { kind: "teammate", teammateId: teammate, runId: run },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
  it("keeps inferred facts out of recall until confirmed", async () => {
    const saved = await memory.save(input("Prefers remote roles"), {
      kind: "teammate",
      teammateId: teammate,
      runId: run,
      messageId: message,
    });
    expect(saved.state).toBe("candidate");
    expect(await memory.recall(teammate, "remote")).toHaveLength(0);
    await memory.approve({ id: saved.id, expectedRevision: 1 });
    expect(await memory.recall(teammate, "remote")).toHaveLength(1);
  });
  it("prevents unverified writes to shared memory and confirmed facts", async () => {
    await expect(
      memory.save(input("Shared preference", null), {
        kind: "teammate",
        teammateId: teammate,
        runId: run,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const saved = await memory.save(input("Prefers remote roles"), user);
    await expect(
      memory.update(
        { ...saved, content: "Actually likes offices", expectedRevision: 1 },
        { kind: "teammate", teammateId: teammate, runId: run },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("confirms a suggestion when the user explicitly saves the same fact", async () => {
    const candidate = await memory.save(input("Prefers remote roles"), {
      kind: "teammate",
      teammateId: teammate,
      runId: run,
      messageId: message,
    });
    const saved = await memory.save(input("Prefers remote roles"), user);
    expect(saved.id).toBe(candidate.id);
    expect(saved.state).toBe("active");
    expect(saved.revision).toBe(2);
    expect(saved.saveOutcome).toBe("confirmed");
  });
  it("uses the explicit save metadata when confirming an expired suggestion", async () => {
    const candidate = await memory.save(
      { ...input("Prefers remote roles"), key: "old.topic" },
      { kind: "teammate", teammateId: teammate, runId: run },
    );
    await pool.query("update memory_items set expires_at=now()-interval '1 second' where id=$1", [
      candidate.id,
    ]);
    const saved = await memory.save(
      {
        ...input("Prefers remote roles"),
        kind: "preference",
        key: "career.location",
        pinned: true,
      },
      user,
    );
    expect(saved).toMatchObject({
      id: candidate.id,
      state: "active",
      revision: 2,
      kind: "preference",
      key: "career.location",
      pinned: true,
      expiresAt: null,
    });
    expect(await memory.recall(teammate, "remote")).toHaveLength(1);
  });
  it("checks the submitted topic key before confirming a duplicate suggestion", async () => {
    await memory.save({ ...input("Prefers local roles"), key: "career.location" }, user);
    const candidate = await memory.save(input("Prefers remote roles"), {
      kind: "teammate",
      teammateId: teammate,
      runId: run,
    });
    await expect(
      memory.save({ ...input("Prefers remote roles"), key: "career.location" }, user),
    ).rejects.toMatchObject({ status: 409 });
    expect((await memory.get(candidate.id, user)).state).toBe("candidate");
  });
  it("requires verified user intent even for forgetting the teammate's own memory", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    await expect(
      memory.forget(
        { id: saved.id, expectedRevision: 1 },
        { kind: "teammate", teammateId: teammate, runId: run },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("requires explicit correction when a topic key conflicts", async () => {
    await memory.save({ ...input("Prefers remote roles"), key: "career.location" }, user);
    await expect(
      memory.save({ ...input("Prefers local roles"), key: "career.location" }, user),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("includes pinned facts without an unrelated recent-memory fallback", async () => {
    await memory.save({ ...input("Vegetarian"), pinned: true }, user);
    await memory.save(input("Prefers remote roles"), user);
    expect((await memory.recall(teammate, "astronomy")).map((i) => i.content)).toEqual([
      "Vegetarian",
    ]);
  });
  it("finds relevant facts from a full natural-language request and topic keys", async () => {
    await memory.save(
      { ...input("Vegetarian; allergic to peanuts."), key: "diet.allergies" },
      user,
    );
    expect(
      await memory.recall(teammate, "Without searching the internet, what am I allergic to?"),
    ).toHaveLength(1);
    expect(await memory.recall(teammate, "diet allergies")).toHaveLength(1);
  });
  it("does not force unrelated semantic neighbors into the context", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    await pool.query("insert into memory_embeddings values($1,1,'test:3','[0,1,0]')", [saved.id]);
    expect(
      await memory.recall(teammate, "astronomy", { vector: [1, 0, 0], model: "test:3" }),
    ).toHaveLength(0);
  });
  it("restores metadata as well as the saved content", async () => {
    const saved = await memory.save(
      { ...input("Prefers remote roles"), pinned: true, key: "career.location" },
      user,
    );
    await memory.update(
      {
        ...saved,
        pinned: false,
        key: "career.updated",
        content: "Prefers hybrid roles",
        expectedRevision: 1,
      },
      user,
    );
    const restored = await memory.restore({ id: saved.id, expectedRevision: 2, revision: 1 });
    expect(restored.pinned).toBe(true);
    expect(restored.key).toBe("career.location");
  });
  it("does lexical search with exact names and literal wildcard characters", async () => {
    await memory.save(input("Works with Project Falcon"), user);
    await memory.save(input("Target is 100% remote"), user);
    expect(await memory.list({ teammateId: teammate, query: "Falcon" }, user)).toHaveLength(1);
    expect(await memory.list({ teammateId: teammate, query: "100%" }, user)).toHaveLength(1);
  });
  it("rejects expired inputs and invalidates context when a fact expires", async () => {
    await expect(
      memory.save({ ...input("Temporary fact"), expiresAt: new Date(0).toISOString() }, user),
    ).rejects.toMatchObject({ status: 400 });
    const saved = await memory.save(input("Temporary fact"), user);
    const generation = await memory.generation(teammate);
    await pool.query("update memory_items set expires_at=now()-interval '1 second' where id=$1", [
      saved.id,
    ]);
    expect(await memory.recall(teammate, "Temporary")).toHaveLength(0);
    expect(await memory.generation(teammate)).not.toBe(generation);
    expect(await memory.list({ teammateId: teammate, includeExpired: true }, user)).toHaveLength(1);
  });
  it("adds lessons as pinned lesson memories that survive the next memory change", async () => {
    // A short lesson is kept, as a teammate file allows; a blank one or a repeat is not.
    await memory.addLessons(teammate, [
      "Ask before booking flights",
      "ok",
      "  ",
      "Ask before booking flights",
    ]);
    const lessons = async () =>
      (await pool.query("select text from lessons where teammate_id=$1", [teammate])).rows
        .map((row) => row.text)
        .sort();
    expect(await lessons()).toEqual(["Ask before booking flights", "ok"]);
    const [item] = await memory.list({ teammateId: teammate }, user);
    expect(item).toMatchObject({ kind: "lesson", pinned: true });
    // Lessons are rebuilt from memory on every change, so an added lesson must still be there.
    await memory.save(input("Prefers remote roles"), user);
    await memory.addLessons(teammate, ["Write short summaries"]);
    expect(await lessons()).toEqual(["Ask before booking flights", "Write short summaries", "ok"]);
  });
  it("marks affected executing runs for cancellation on corrections", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    await pool.query("update runs set status='running' where id=$1", [run]);
    await memory.update({ ...saved, content: "Prefers hybrid roles", expectedRevision: 1 }, user);
    expect(
      (await pool.query("select cancel_requested_at from runs where id=$1", [run])).rows[0]
        .cancel_requested_at,
    ).not.toBeNull();
  });
  it("forgets history, vectors and jobs, retaining a non-content tombstone", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    await pool.query("insert into memory_embeddings values($1,1,'test:3','[1,0,0]')", [saved.id]);
    await memory.forget({ id: saved.id, expectedRevision: 1 }, user);
    for (const table of ["memory_revisions", "memory_embeddings", "memory_jobs"])
      expect(
        (await pool.query(`select * from ${table} where memory_id=$1`, [saved.id])).rowCount,
      ).toBe(0);
    expect(
      (await pool.query("select content,state from memory_items where id=$1", [saved.id])).rows[0],
    ).toEqual({ content: "", state: "deleted" });
    await expect(memory.history(saved.id, user)).rejects.toMatchObject({ status: 404 });
    await expect(
      memory.save(input("Prefers remote roles"), {
        kind: "teammate",
        teammateId: teammate,
        runId: run,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("does not relearn a forgotten source under a paraphrase", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user, {
      source: { type: "teammate", messageId: message, runId: run },
    });
    await memory.forget({ id: saved.id, expectedRevision: 1 }, user);
    await expect(
      memory.save(input("Would like to work from home"), {
        kind: "teammate",
        teammateId: teammate,
        runId: run,
        messageId: message,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("keeps shared memory scalable while bounding the compatibility profile", async () => {
    await memory.save(input("x".repeat(7999), null), user);
    await memory.save(input("another shared fact", null), user);
    expect(await memory.list({ teammateId: null }, user)).toHaveLength(2);
    expect(
      (await pool.query("select about_me from settings where id=1")).rows[0].about_me.length,
    ).toBeLessThanOrEqual(8000);
  });
  it("rolls back memory and revision if outbox insertion fails", async () => {
    await pool.query(
      "create function memory_test_fail_job() returns trigger language plpgsql as $$ begin raise exception 'test fault'; end $$",
    );
    await pool.query(
      "create trigger memory_test_job_failure before insert on memory_jobs for each row execute function memory_test_fail_job()",
    );
    try {
      // The database's own error, never Drizzle's, whose message is the SQL. A raised exception's
      // message can quote any value, so it says only its SQLSTATE.
      await expect(memory.save(input("A transaction that must roll back"), user)).rejects.toThrow(
        /^The database refused the query \(SQLSTATE P0001\)\.$/,
      );
      expect(await memory.list({ teammateId: teammate }, user)).toHaveLength(0);
      expect((await pool.query("select * from memory_revisions")).rowCount).toBe(0);
    } finally {
      await pool.query("drop trigger memory_test_job_failure on memory_jobs");
      await pool.query("drop function memory_test_fail_job()");
    }
  });
  it("fails a copy whose key the other teammate already uses with the database's message", async () => {
    await memory.save({ ...input("Prefers remote roles"), key: "career.location" }, user);
    await memory.save({ ...input("Prefers local roles", peer), key: "career.location" }, user);
    await expect(memory.copyTeammate(teammate, peer)).rejects.toThrow(
      /^duplicate key value violates unique constraint "memory_items_live_topic"$/,
    );
    expect(await memory.list({ teammateId: peer }, user)).toHaveLength(1);
  });
  it("combines semantic and lexical recall while ignoring stale vectors", async () => {
    const semantic = await memory.save(input("Enjoys working from home"), user);
    const lexical = await memory.save(input("Prefers remote jobs"), user);
    await pool.query(
      "insert into memory_embeddings values($1,1,'test:3','[1,0,0]'),($2,1,'test:3','[0,1,0]')",
      [semantic.id, lexical.id],
    );
    const results = await memory.recall(teammate, "remote", { vector: [1, 0, 0], model: "test:3" });
    expect(results.map((i) => i.id)).toContain(semantic.id);
    expect(results.map((i) => i.id)).toContain(lexical.id);
    await memory.update(
      { ...semantic, content: "Prefers working at an office", expectedRevision: 1 },
      user,
    );
    expect(
      (await pool.query("select * from memory_embeddings where memory_id=$1", [semantic.id]))
        .rowCount,
    ).toBe(0);
  });
  it("indexes a current revision through an actual compatible HTTP endpoint", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    const jobs = new MemoryJobs(memory, new MemoryAI(db, config()));
    await jobs.tick();
    const { rows } = await pool.query(
      "select revision,model from memory_embeddings where memory_id=$1",
      [saved.id],
    );
    expect(rows[0]).toEqual({ revision: 1, model: "test:3" });
    expect(requestCount).toBe(1);
  });
  it("does not recreate vectors when forgotten during an embedding request", async () => {
    const saved = await memory.save(input("Prefers remote roles"), user);
    const jobs = new MemoryJobs(memory, new MemoryAI(db, config()));
    hold = () => {};
    const tick = jobs.tick();
    await expect.poll(() => requestCount).toBe(1);
    await memory.forget({ id: saved.id, expectedRevision: 1 }, user);
    hold!();
    hold = undefined;
    await tick;
    expect((await pool.query("select * from memory_embeddings")).rowCount).toBe(0);
  });
  it("extracts only supported quotes as teammate-scoped suggestions", async () => {
    response = {
      choices: [
        {
          message: {
            content: JSON.stringify({
              memories: [
                {
                  content: "Prefers remote jobs",
                  kind: "preference",
                  evidence: "I prefer remote jobs",
                },
                {
                  content: "Likes offices",
                  kind: "preference",
                  evidence: "a fabricated quotation",
                },
              ],
            }),
          },
        },
      ],
    };
    await memory.queueExtraction(run);
    const cfg = config();
    delete cfg.embeddingUrl;
    await new MemoryJobs(memory, new MemoryAI(db, cfg)).tick();
    const items = await memory.list({ teammateId: teammate, candidates: true }, user);
    expect(items).toHaveLength(1);
    expect(items[0]!.state).toBe("candidate");
    expect(items[0]!.source.messageId).toBe(message);
  });
  it("defers budget-exhausted jobs without exhausting their retry allowance", async () => {
    await memory.save(input("Prefers remote roles"), user);
    await pool.query("insert into memory_usage(day,requests) values(current_date,1)");
    await new MemoryJobs(memory, new MemoryAI(db, { ...config(), dailyRequestLimit: 1 })).tick();
    const { rows } = await pool.query(
      "select attempts,available_at>now() as deferred from memory_jobs",
    );
    expect(rows[0]).toEqual({ attempts: 0, deferred: true });
    expect(requestCount).toBe(0);
  });
  it("duplicates all notes, in batches and beyond the UI page size, without copying shared memory", async () => {
    // Inserted directly: a thousand saves would make this test about saving. More than two of
    // copy's batches, and far more than the UI's page.
    const contents = Array.from({ length: 1050 }, (_, index) => `Copy note number ${index}`);
    await pool.query(
      `insert into memory_items(teammate_id,content,fingerprint) select $1,content,fingerprint from unnest($2::text[],$3::text[]) as t(content,fingerprint)`,
      [teammate, contents, contents.map(fingerprint)],
    );
    await memory.save(input("A shared fact", null), user);
    await memory.save(input("Copy note number 7", peer), user);
    await memory.copyTeammate(teammate, peer);
    const copied = async () =>
      (
        await pool.query<{ notes: number; imported: number; revisions: number; jobs: number }>(
          `select count(*)::int as notes,
                  count(*) filter (where i.source->>'type' = 'import')::int as imported,
                  (select count(*)::int from memory_revisions r join memory_items m on m.id = r.memory_id where m.teammate_id = $1) as revisions,
                  (select count(*)::int from memory_jobs j join memory_items m on m.id = j.memory_id where m.teammate_id = $1 and j.kind = 'embed') as jobs
             from memory_items i where i.teammate_id = $1`,
          [peer],
        )
      ).rows[0];
    // The note the peer already had is skipped; every other one gets a revision and an embedding.
    expect(await copied()).toEqual({ notes: 1050, imported: 1049, revisions: 1050, jobs: 1050 });
    await memory.copyTeammate(teammate, peer);
    expect(await copied()).toEqual({ notes: 1050, imported: 1049, revisions: 1050, jobs: 1050 });
  });
  it("tells the observer about each call, without the API key", async () => {
    const seen: MemoryAIRequest[] = [];
    const ai = new MemoryAI(db, { ...config(), apiKey: "sk-memory-observer-secret" }, (request) =>
      seen.push(request),
    );
    await ai.embed("Prefers remote roles");
    // An endpoint that refuses the connection: the call fails before any response.
    const unreachable = new MemoryAI(
      db,
      {
        ...config(),
        embeddingUrl: "http://127.0.0.1:1/v1/embeddings",
        apiKey: "sk-memory-observer-secret",
      },
      (request) => seen.push(request),
    );
    await expect(unreachable.embed("again")).rejects.toThrow();
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      kind: "embedding",
      url,
      body: { model: "test", input: "Prefers remote roles" },
      status: 200,
      response: JSON.stringify({ data: [{ embedding: [1, 0, 0] }] }),
      error: null,
    });
    expect(seen[0]!.firstByteAt).toBeInstanceOf(Date);
    expect(seen[1]).toMatchObject({ status: null, firstByteAt: null, response: null });
    expect(seen[1]!.error).toBeTruthy();
    expect(JSON.stringify(seen)).not.toContain("sk-memory-observer-secret");
  });
  it("keeps working when the observer throws", async () => {
    const ai = new MemoryAI(db, config(), () => {
      throw new Error("observer failed");
    });
    expect(await ai.embed("fact")).toEqual([1, 0, 0]);
  });
  it("does not call an endpoint when disabled and enforces the daily request limit", async () => {
    const disabled = new MemoryAI(db, { ...config(), dailyRequestLimit: 0 });
    expect(await disabled.embed("fact")).toBeUndefined();
    expect(requestCount).toBe(0);
    const ai = new MemoryAI(db, { ...config(), dailyRequestLimit: 1 });
    await ai.embed("fact");
    await expect(ai.embed("fact")).rejects.toThrow("limit");
    expect(requestCount).toBe(1);
  });
});
