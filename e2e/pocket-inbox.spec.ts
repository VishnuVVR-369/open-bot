import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import {
  createApiClient,
  MOBILE_API_HEADER,
  MOBILE_API_VERSION,
  mobileApiHeaders,
  type ChatData,
} from "@open-bot/api";
import { expect, test } from "./fixtures";

const databaseUrl = process.env.POCKET_TEST_DATABASE_URL;
if (
  databaseUrl &&
  (!["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname) ||
    new URL(databaseUrl).pathname !== "/openbot_pocket_test")
) {
  throw new Error("A disposable local openbot_pocket_test database is required.");
}
const db = new pg.Pool({ connectionString: databaseUrl ?? "postgres://unused" });
const email = "pocket-e2e@example.test";
const password = "Pocket-test-password-only-2026";
const evidence = process.env.POCKET_TEST_EVIDENCE_DIR;
async function record(name: string, data: unknown) {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  await writeFile(path.join(evidence, name), JSON.stringify(data, null, 2));
}
async function seedChat(count: number) {
  const teammateId = randomUUID(),
    chatId = randomUUID();
  await db.query(
    "insert into teammates(id,name,slug,role,color) values($1,'Pocket Reviewer',$2,'assistant','#7C5CFF')",
    [teammateId, `pocket-${teammateId}`],
  );
  await db.query(
    "insert into chats(id,kind,title,teammate_id,read_at) values($1,'direct','Pocket inbox verification',$2,now()-interval '2 days')",
    [chatId, teammateId],
  );
  const runs: string[] = [];
  for (let index = 1; index <= count; index++) {
    const id = randomUUID();
    const at = new Date(Date.now() - (count - index + 5) * 60_000).toISOString();
    const text = `Pocket report ${index}: your inbox update is ready.`;
    await db.query(
      "insert into runs(id,chat_id,teammate_id,trigger,prompt,status,final_text,created_at,started_at,completed_at) values($1,$2,$3,'user','Summarize my inbox','completed',$4,$5,$5,$5)",
      [id, chatId, teammateId, text, at],
    );
    await db.query("insert into run_events(run_id,chat_id,payload) values($1,$2,$3)", [
      id,
      chatId,
      {
        type: "item",
        item: {
          id: `answer-${id}`,
          kind: "message",
          phase: "final",
          status: "completed",
          startedAt: at,
          completedAt: at,
          text,
        },
      },
    ]);
    runs.push(id);
  }
  return { teammateId, chatId, runs };
}

test.describe("isolated pocket inbox regression", () => {
  test.skip(!databaseUrl, "Use pnpm test:pocket-inbox for a disposable local stack.");

  test.beforeAll(async ({ request, baseURL }) => {
    const existing = await db.query('select id from "user"');
    if (!existing.rowCount) {
      const response = await request.post("/api/auth/sign-up/email", {
        headers: { origin: baseURL! },
        data: { name: "Pocket Owner", email, password },
      });
      expect(response.ok()).toBeTruthy();
    }
  });
  test.afterAll(async () => {
    await db.end();
  });
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("/");
  });

  test("phone API finds an older reply, pages continuously to it, and replays its later events", async ({
    page,
    context,
    baseURL,
  }) => {
    const cookie = (await context.cookies(baseURL))
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    const api = createApiClient({
      appUrl: baseURL!,
      headers: () => ({ cookie, ...mobileApiHeaders() }),
    });
    const { teammateId, chatId, runs } = await seedChat(75);
    const target = runs[0]!;
    const notification = (
      await db.query(
        "insert into notifications(kind,title,body,teammate_id,chat_id,run_id) values('run_finished','Pocket older reply','Your first report is ready',$1,$2,$3) returning id",
        [teammateId, chatId, target],
      )
    ).rows[0];
    const results = await api.search.messages({ query: "Pocket report 1:" });
    expect(results.some((result) => result.runId === target)).toBeTruthy();
    const linked = (await api.notifications.list()).find((item) => item.id === notification.id)!;
    expect(linked).toMatchObject({ chatId, runId: target, readAt: null });
    const home = await api.home.get({
      awaySince: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });
    expect(home.unreadNotifications).toBeGreaterThan(0);
    const pages: ChatData[] = [];
    let before: string | undefined;
    do {
      const data = await api.chats.get({ chatId, ...(before ? { before } : {}) });
      pages.push(data);
      before = data.entries[0]?.at;
      if (!data.hasMore) break;
    } while (pages.length < 10);
    const ids = pages.flatMap((data) =>
      data.entries.filter((entry) => entry.type === "run").map((entry) => entry.run.id),
    );
    expect(ids).toHaveLength(75);
    expect(new Set(ids).size).toBe(75);
    expect(ids).toContain(target);
    const cursor = pages[0]!.cursor;
    const event = (
      await db.query(
        "insert into run_events(run_id,chat_id,payload) values($1,$2,$3) returning id",
        [
          target,
          chatId,
          { type: "delta", itemId: `answer-${target}`, delta: " Follow-up delivered while away." },
        ],
      )
    ).rows[0];
    const replay = await page.evaluate(
      async ({ chatId, cursor, eventId }) => {
        const response = await fetch(`/api/stream?chat=${chatId}&after=${cursor}`);
        const reader = response.body!.getReader();
        let transcript = "";
        const timeout = setTimeout(() => void reader.cancel(), 15_000);
        try {
          while (!transcript.includes(`"id":${eventId},`)) {
            const part = await reader.read();
            if (part.done) break;
            transcript += new TextDecoder().decode(part.value);
          }
        } finally {
          clearTimeout(timeout);
          await reader.cancel();
        }
        return transcript;
      },
      { chatId, cursor, eventId: Number(event.id) },
    );
    expect(replay).toContain("Follow-up delivered while away.");
    expect(replay).toContain(target);
    await api.notifications.markRead({ ids: [notification.id] });
    expect(
      (await api.notifications.list()).find((item) => item.id === notification.id)?.readAt,
    ).not.toBeNull();
    await record("pocket-api-history-and-replay.json", {
      search: results,
      notification: linked,
      home,
      history: pages.map((data) => ({
        count: data.entries.length,
        first: data.entries[0]?.at,
        last: data.entries.at(-1)?.at,
        hasMore: data.hasMore,
        cursor: data.cursor,
      })),
      totalUniqueReplies: new Set(ids).size,
      replay,
    });
  });

  test("a bounded web refresh marks a newly completed reply read even when the page stays full", async ({
    page,
    context,
    baseURL,
  }) => {
    const { teammateId, chatId } = await seedChat(30);
    await page.evaluate(() => localStorage.setItem("open-bot:computer-panel", "closed"));
    await page.goto(`/chats/${chatId}`);
    await expect(page.getByTestId("run")).toHaveCount(30);
    const readAt = async () =>
      (
        await db.query("select read_at from chats where id=$1", [chatId])
      ).rows[0].read_at.getTime() as number;
    await expect.poll(readAt).toBeGreaterThan(Date.now() - 60_000);
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({
        path: path.join(evidence, "web-chat-before-bounded-refresh.png"),
        fullPage: true,
      });
    }
    const previousRead = await readAt();
    const runId = randomUUID();
    const at = new Date(Math.max(Date.now(), previousRead + 1)).toISOString();
    const text = "New pocket inbox reply arrived: your latest report is ready.";
    await db.query(
      "insert into runs(id,chat_id,teammate_id,trigger,prompt,status,final_text,created_at,started_at,completed_at) values($1,$2,$3,'user','Latest inbox update','completed',$4,$5,$5,$5)",
      [runId, chatId, teammateId, text, at],
    );
    await db.query("insert into run_events(run_id,chat_id,payload) values($1,$2,$3)", [
      runId,
      chatId,
      {
        type: "item",
        item: {
          id: `answer-${runId}`,
          kind: "message",
          phase: "final",
          status: "completed",
          startedAt: at,
          completedAt: at,
          text,
        },
      },
    ]);
    const cookie = (await context.cookies(baseURL))
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    const api = createApiClient({
      appUrl: baseURL!,
      headers: () => ({ cookie, ...mobileApiHeaders() }),
    });
    expect((await api.chats.list()).find((chat) => chat.id === chatId)?.unread).toBe(true);
    await db.query("select pg_notify('openbot_chat',$1)", [chatId]);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await expect(page.getByTestId("run")).toHaveCount(30);
    await expect.poll(readAt).toBeGreaterThan(previousRead);
    await expect
      .poll(async () => (await api.chats.list()).find((chat) => chat.id === chatId)?.unread)
      .toBe(false);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "web-chat-after-bounded-refresh.png"),
        fullPage: true,
      });
    await record("web-bounded-refresh-read-state.json", {
      before: { completedRepliesShown: 30, readAt: new Date(previousRead).toISOString() },
      after: {
        completedRepliesShown: await page.getByTestId("run").count(),
        newReply: text,
        readAt: new Date(await readAt()).toISOString(),
        chat: (await api.chats.list()).find((chat) => chat.id === chatId),
      },
    });
  });

  test("refuses an Android build that wasn't made for this server, and leaves the browser alone", async ({
    page,
    context,
    baseURL,
  }) => {
    const cookie = (await context.cookies(baseURL))
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    const older = mobileApiHeaders(MOBILE_API_VERSION - 1);
    const newer = mobileApiHeaders(MOBILE_API_VERSION + 1);
    const call = (path: string, method: "GET" | "POST", headers: Record<string, string>) =>
      fetch(`${baseURL}${path}`, {
        method,
        headers: {
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
    /** The refusal the phone knows: its status, with the number this server runs. */
    const expectRefused = async (response: Response, words = /open-bot server/) => {
      expect(response.status).toBe(426);
      expect(response.headers.get(MOBILE_API_HEADER)).toBe(String(MOBILE_API_VERSION));
      expect(((await response.json()) as { error: string }).error).toMatch(words);
    };

    // The API: signed in or not, older or newer.
    for (const headers of [{ cookie, ...older }, { cookie, ...newer }, older])
      await expectRefused(await call("/api/rpc/chats/list", "POST", headers));
    // A write saying no number, with no Origin: a build before the check, or a browser whose
    // Origin something removed. The same refusal, in words that take it for neither.
    await expectRefused(
      await call("/api/rpc/chats/list", "POST", { cookie }),
      /^open-bot can't tell what sent this request\./,
    );
    // The stream, a file, sign-in, the session and the route a refused build asks again.
    await expectRefused(await call("/api/stream", "GET", { cookie, ...older }));
    await expectRefused(
      await call("/api/files/download?path=%2Fhome%2Fbot", "GET", { cookie, ...older }),
    );
    await expectRefused(await call("/api/auth/get-session", "GET", { cookie, ...older }));
    await expectRefused(
      await call("/api/auth/sign-in/email", "POST", { "expo-origin": "openbot://", ...older }),
    );
    await expectRefused(await call("/api/mobile/version", "GET", newer));
    await expectRefused(await call("/api/mobile/version", "GET", {}));

    // This server's own number goes on to the session check, and to what it asked for.
    const current = mobileApiHeaders();
    expect((await call("/api/rpc/chats/list", "POST", current)).status).toBe(401);
    expect((await call("/api/rpc/chats/list", "POST", { cookie, ...current })).status).toBe(200);
    const session = await call("/api/auth/get-session", "GET", { cookie, ...current });
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe(email);
    const asked = await call("/api/mobile/version", "GET", current);
    expect(asked.status).toBe(200);
    expect(await asked.json()).toEqual({ version: MOBILE_API_VERSION });

    // The browser says no number and is left alone: its own page reads, writes and follows the
    // stream as before (it signed in above the same way).
    const fromPage = await page.evaluate(async () => {
      const write = await fetch("/api/rpc/chats/list", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const session = await fetch("/api/auth/get-session");
      const stream = await fetch("/api/stream");
      await stream.body?.cancel();
      return { write: write.status, session: session.status, stream: stream.status };
    });
    expect(fromPage).toEqual({ write: 200, session: 200, stream: 200 });
  });
});
