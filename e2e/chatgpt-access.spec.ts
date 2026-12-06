import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  callbackId,
  ChatgptStandIn,
  MCP_VERSION,
  type Authorization,
  type ChatgptClient,
  type Tokens,
} from "./stand-ins/chatgpt";
import { ChatgptWebhooks } from "./stand-ins/chatgpt-webhooks";
import { MODEL_STAND_IN_REPLY, ModelStandIn } from "./stand-ins/model";
import { expect, test, type Page } from "./fixtures";
import {
  apiFor,
  createTeammate,
  e2eStack,
  owner,
  runTag,
  sendMessage,
  suiteLock,
  testLabel,
  uniqueName,
  waitForLastRun,
} from "./helpers";

/**
 * ChatGPT connecting open-bot as a plugin: discovery, its client metadata document, sign-in and
 * consent, tokens, the MCP endpoint, event subscriptions, and Disconnect. ChatGPT is a stand-in,
 * and so is its webhook receiver; start the web app and the worker pointed at them first:
 *
 *   CHATGPT_BASE_URL=http://127.0.0.1:4797 CHATGPT_WEBHOOK_BASE_URL=http://127.0.0.1:4798 pnpm dev
 *
 * then run with E2E_CHATGPT=1. The suite needs an app ChatGPT has never connected to, since it
 * ends by disconnecting ChatGPT; on one it has, it skips. One run at a time per app.
 *
 * Handing work to a teammate also runs the teammate's turn, on a stand-in model: start the worker
 * with OPEN_BOT_PLAN_BASE_URL=http://127.0.0.1:4795/model and set E2E_MODEL_STAND_IN=1. Without
 * it, that test skips rather than spend the owner's plan.
 */

const db = new pg.Pool({ connectionString: e2eStack().databaseUrl, max: 2 });
test.afterAll(() => db.end());

/** Every client id ChatGPT can use, the stable one and the callback-specific ones. */
const CHATGPT_CLIENTS = "https://chatgpt.com/oauth/%";
const STABLE_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

async function chatgptClients(): Promise<number> {
  const { rows } = await db.query<{ count: string }>(
    "select count(*) from oauth_provider_client where client_id like $1",
    [CHATGPT_CLIENTS],
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Keeps `page` off the real chatgpt.com: a navigation there (open-bot sending the browser back to
 * ChatGPT) is recorded and answered with a blank page, and anything else is refused. Gives back
 * the list of those navigations, which grows as they happen.
 */
async function backToChatgpt(page: Page): Promise<URL[]> {
  const redirects: URL[] = [];
  await page.route("https://chatgpt.com/**", async (route) => {
    if (!route.request().isNavigationRequest()) return route.abort();
    redirects.push(new URL(route.request().url()));
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>Back in ChatGPT</p>" });
  });
  return redirects;
}

/**
 * Opens an authorization URL in `page`, answers the consent page, and gives back where open-bot
 * then sent the browser: ChatGPT's redirect URI, with its query.
 */
async function answerConsent(
  page: Page,
  redirects: URL[],
  authorization: Authorization,
  answer: "Allow" | "Deny",
): Promise<URL> {
  const before = redirects.length;
  await page.goto(authorization.url);
  await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
  await page.getByRole("button", { name: answer, exact: true }).click();
  await expect.poll(() => redirects.length, { timeout: 30_000 }).toBe(before + 1);
  return redirects[before]!;
}

/**
 * Where an authorization request first sends a signed-in owner, read from the 302 (with the
 * browser's session): a page of open-bot, or ChatGPT's redirect URI. Read without following it,
 * since Playwright can't catch a redirect's second leg, and a browser would land on chatgpt.com.
 */
async function firstStop(
  page: Page,
  url: string,
  init: { method?: "GET" | "POST"; form?: Record<string, string> } = {},
): Promise<URL> {
  const response =
    init.method === "POST"
      ? await page.request.post(url, {
          form: init.form,
          maxRedirects: 0,
          headers: { origin: new URL(url).origin },
        })
      : await page.request.get(url, { maxRedirects: 0 });
  expect(response.status(), await response.text()).toBe(302);
  return new URL(response.headers().location!, url);
}

/** The code from a redirect back to ChatGPT, after checking `state` and RFC 9207's `iss`. */
function codeFrom(redirect: URL, client: ChatgptClient, authorization: Authorization): string {
  expect(`${redirect.origin}${redirect.pathname}`).toBe(client.redirectUri);
  expect(redirect.searchParams.get("state")).toBe(authorization.state);
  expect(redirect.searchParams.get("iss")).toBe(client.discovery!.server.issuer);
  const code = redirect.searchParams.get("code");
  expect(code).toBeTruthy();
  return code!;
}

test.describe("ChatGPT access, against a stand-in for ChatGPT", () => {
  test.skip(
    !process.env.E2E_CHATGPT,
    "Set E2E_CHATGPT=1 with the web app's CHATGPT_BASE_URL and the worker's CHATGPT_WEBHOOK_BASE_URL pointed at the stand-ins.",
  );
  test.describe.configure({ mode: "serial" });

  const standIn = new ChatgptStandIn();
  const webhooks = new ChatgptWebhooks();
  /** ChatGPT's callback for this run's event subscriptions. */
  const events = webhooks.callback(callbackId("events"));
  const model = process.env.E2E_MODEL_STAND_IN ? new ModelStandIn() : null;
  const appUrl = e2eStack().baseUrl.replace(/\/+$/, "");
  const origin = new URL(appUrl).origin;
  const chatgpt = standIn.client(appUrl);
  let teammate = "";
  let release: (() => Promise<void>) | null = null;
  let tokens: Tokens = {};

  test.beforeAll(async () => {
    release = await suiteLock(db, "chatgpt access");
    if (!release) return;
    if ((await chatgptClients()) > 0) {
      await release();
      release = null;
      return;
    }
    await standIn.start();
    await webhooks.start();
    await model?.start();
  });

  test.beforeEach(() => {
    test.skip(
      !release,
      "ChatGPT has connected to this app before, or another run is testing it: the suite disconnects ChatGPT, so it leaves this app alone.",
    );
  });

  test.afterAll(async () => {
    if (!release) return;
    // The last test disconnects ChatGPT and connects it again; this leaves it disconnected, as
    // it found it, also after a run that failed early.
    await db.query("delete from oauth_provider_client where client_id like $1", [CHATGPT_CLIENTS]);
    await db.query("delete from chatgpt_event_subscriptions where client_id like $1", [
      CHATGPT_CLIENTS,
    ]);
    await standIn.close();
    await webhooks.close();
    await model?.close();
    await release();
  });

  /** A tool call from ChatGPT, with the current access token. */
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await chatgpt.rpc(
      "tools/call",
      { name, arguments: args },
      tokens.access_token!,
    );
    expect(response.status, name).toBe(200);
    return response.body.result as {
      isError?: boolean;
      content: { type: string; text: string }[];
      structuredContent: Record<string, unknown>;
    };
  };

  test("an unauthenticated request gets a challenge that leads to the discovery documents", async ({
    request,
  }) => {
    const found = await chatgpt.discover();
    expect(found.challenge.status).toBe(401);
    expect(found.challenge.resourceMetadata).toBe(
      `${origin}/.well-known/oauth-protected-resource/api/mcp`,
    );
    expect(found.challenge.scope).toBe("openbot offline_access");

    expect(found.resource.resource).toBe(`${origin}/api/mcp`);
    expect(found.resource.authorization_servers).toEqual([origin]);
    expect(found.resource.scopes_supported).toEqual(["openbot", "offline_access"]);
    const root = await request.get("/.well-known/oauth-protected-resource");
    expect(await root.json()).toEqual(found.resource);

    expect(found.server).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
      token_endpoint: `${origin}/api/auth/oauth2/token`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      // ChatGPT's document declares `private_key_jwt`; nothing else would work.
      token_endpoint_auth_methods_supported: ["private_key_jwt"],
    });
    expect(found.server.registration_endpoint).toBeUndefined();
    // RP-initiated logout is off, so neither document names its endpoint.
    expect(found.server.end_session_endpoint).toBeUndefined();
    expect(found.openid?.end_session_endpoint).toBeUndefined();
    expect(found.openid?.token_endpoint_auth_methods_supported).toEqual(["private_key_jwt"]);
    // A HEAD request for a document answers like the GET, without a body.
    const head = await request.head("/.well-known/oauth-protected-resource/api/mcp");
    expect(head.status()).toBe(200);
    expect(found.server.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(found.openid?.issuer).toBe(origin);

    // The endpoint takes only POSTs, and no client can register itself.
    expect((await request.get("/api/mcp")).status()).toBe(405);
    const register = await request.post("/api/auth/oauth2/register", {
      data: { redirect_uris: [STABLE_REDIRECT] },
      headers: { origin },
    });
    expect(register.status()).toBe(404);
  });

  test("a client that isn't ChatGPT is refused before the owner is asked", async ({ page }) => {
    for (const clientId of [
      "https://evil.example/oauth/client.json",
      "https://chatgpt.com.evil.example/oauth/client.json",
      "https://chatgpt.com/other/client.json",
      "https://chatgpt.com/oauth/client.json?next=1",
      "http://chatgpt.com/oauth/client.json",
      "some-registered-looking-client",
    ]) {
      const url = new URL(chatgpt.authorize().url);
      url.searchParams.set("client_id", clientId);
      const response = await page.request.get(url.toString(), { maxRedirects: 0 });
      // A metadata URL open-bot won't fetch is refused outright; any other id is an unknown
      // client, sent to the error page. Neither reaches the redirect URI.
      const error =
        response.status() === 302
          ? new URL(response.headers().location!).searchParams.get("error")
          : (await response.json()).error;
      expect(response.headers().location ?? "", clientId).not.toContain("chatgpt.com");
      expect(error, clientId).toBe("invalid_client");
    }
    expect(await chatgptClients()).toBe(0);
    expect(standIn.fetched).toEqual([]);
  });

  test("the owner allows ChatGPT, which gets tokens with PKCE and rotates them", async ({
    page,
  }) => {
    teammate = uniqueName("Dot");
    await createTeammate(page, teammate);

    // The first request: open-bot reads ChatGPT's metadata document and asks the owner.
    const redirects = await backToChatgpt(page);
    const first = chatgpt.authorize();
    await page.goto(first.url);
    await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
    await expect(page.getByText("ChatGPT (chatgpt.com) wants to use open-bot")).toBeVisible();
    await expect(page.getByText("See your team and its work")).toBeVisible();
    await expect(page.getByText("Act for you")).toBeVisible();
    await expect(page.getByText("Stay connected")).toBeVisible();
    await expect(
      page.getByText("It stays connected until you disconnect it, or after 30 days without use."),
    ).toBeVisible();
    // Both answers are in the first screen, without scrolling.
    for (const name of ["Allow", "Deny"])
      await expect(page.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
    // From the stand-in, or from the web app's copy of the last 5 minutes (it is cacheable).
    expect(await chatgptClients()).toBe(1);
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => redirects.length, { timeout: 30_000 }).toBe(1);
    const firstCode = codeFrom(redirects[0]!, chatgpt, first);

    // A code is bound to its PKCE challenge: the wrong verifier gets nothing.
    const stolen = await chatgpt.exchange(firstCode, "a".repeat(43));
    expect(stolen.access_token).toBeUndefined();
    expect(stolen.error).toBeTruthy();

    // With consent given, the next request asks again: anyone can send the owner this link.
    const second = chatgpt.authorize();
    const code = codeFrom(await answerConsent(page, redirects, second, "Allow"), chatgpt, second);
    // Each Allow sent the browser back to ChatGPT once, and only once.
    expect(redirects).toHaveLength(2);
    tokens = await chatgpt.exchange(code, second.verifier);
    expect(tokens.error).toBeUndefined();
    expect(tokens.token_type?.toLowerCase()).toBe("bearer");
    expect(tokens.scope?.split(" ").sort()).toEqual(["offline_access", "openbot"]);
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();
    // ChatGPT authenticated with a client assertion, checked against its published keys.
    expect(standIn.fetched).toContain("/oauth/jwks.json");

    const rotated = await chatgpt.refresh(tokens.refresh_token!);
    expect(rotated.error).toBeUndefined();
    expect(rotated.access_token).toBeTruthy();
    expect(rotated.refresh_token).toBeTruthy();
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    tokens = rotated;
  });

  test("a request never skips the consent page once ChatGPT is allowed", async ({ page }) => {
    const consentPage = (stop: URL) => {
      expect(stop.origin).toBe(origin);
      expect(stop.pathname).toBe("/oauth/consent");
      expect(stop.searchParams.get("code")).toBeNull();
    };
    const asked = new URL(chatgpt.authorize().url);
    consentPage(await firstStop(page, asked.toString()));
    // `prompt=none` asks for no page at all; it gets the consent page.
    asked.searchParams.set("prompt", "none");
    const none = await firstStop(page, asked.toString());
    consentPage(none);
    expect(none.searchParams.get("prompt")).toBe("consent");
    // The same request as a form POST.
    const form = Object.fromEntries(new URL(chatgpt.authorize().url).searchParams);
    consentPage(
      await firstStop(page, `${origin}/api/auth/oauth2/authorize`, { method: "POST", form }),
    );
    // A request object could bring its own prompt; it is refused.
    for (const name of ["request", "request_uri"]) {
      const withObject = new URL(chatgpt.authorize().url);
      withObject.searchParams.set(name, name === "request" ? "e30.e30." : "urn:x:1");
      const response = await page.request.get(withObject.toString(), { maxRedirects: 0 });
      expect(response.status(), name).toBe(400);
      expect(response.headers().location).toBeUndefined();
    }

    // Asked to sign in again (`prompt=login`), the owner does, though signed in, and then answers.
    if (owner.password) {
      const again = new URL(chatgpt.authorize().url);
      again.searchParams.set("prompt", "login");
      await page.goto(again.toString());
      await expect(page).toHaveURL(/\/login\?/);
      await expect(
        page.getByText("Sign in to let ChatGPT work with your teammates."),
      ).toBeVisible();
      await page.getByLabel("Email").fill(owner.email);
      await page.getByLabel("Password", { exact: true }).fill(owner.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
    }

    // The page itself tells the owner when to say no.
    await page.goto(chatgpt.authorize().url);
    await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
    await expect(page.getByTestId("consent-warning")).toHaveText(
      "Allow only if you just added open-bot in your own ChatGPT. If someone sent you this link, choose Deny.",
    );
  });

  test("ChatGPT discovers the MCP server, lists its tools and calls one", async () => {
    const token = tokens.access_token!;
    const discovered = await chatgpt.rpc("server/discover", {}, token);
    expect(discovered.status).toBe(200);
    expect(discovered.body.result.supportedVersions).toContain(MCP_VERSION);
    expect(discovered.body.result.capabilities.tools).toBeDefined();
    expect(discovered.body.result.instructions).toContain("open-bot");

    const listed = await chatgpt.rpc("tools/list", {}, token);
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_teammates",
      "teammate_status",
      "get_run",
      "list_approvals",
      "search_history",
      "list_automations",
      "delegate",
      "reply_to_teammate",
      "stop_run",
      "decide_approval",
    ]);
    expect(listed.body.result.tools[0]).toMatchObject({
      name: "list_teammates",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    });

    const called = await chatgpt.rpc(
      "tools/call",
      { name: "list_teammates", arguments: {} },
      token,
    );
    expect(called.status).toBe(200);
    const result = called.body.result;
    expect(result.isError).toBeFalsy();
    const member = result.structuredContent.teammates.find(
      (entry: { name: string }) => entry.name === teammate,
    );
    expect(member).toMatchObject({ name: teammate, job: "test assistant" });
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toContain(`${teammate}`);
    expect(result.content[0].text).toContain("Test assistant.");
    expect(result.content[0].text).not.toMatch(/[|*#`]/);

    // A token whose signature doesn't check out starts sign-in again.
    const forged = await chatgpt.rpc("tools/list", {}, `${token.slice(0, -4)}AAAA`);
    expect(forged.status).toBe(401);
    expect(forged.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  test("ChatGPT reads what a teammate is doing, its results, approvals, history and automations", async () => {
    const token = tokens.access_token!;
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await chatgpt.rpc("tools/call", { name, arguments: args }, token);
      expect(response.status, name).toBe(200);
      return response.body.result as {
        isError?: boolean;
        content: { type: string; text: string }[];
        structuredContent: Record<string, unknown>;
      };
    };
    // Work the teammate did and waits on, written as the worker writes it. It all belongs to the
    // run's teammate, so the teardown deletes it with the teammate.
    const word = `Quokka${runTag()}`;
    const { rows } = await db.query<{ id: string; chat: string }>(
      `select t.id, c.id as chat from teammates t join chats c on c.teammate_id = t.id and c.main
        where t.name = $1`,
      [teammate],
    );
    const { id: teammateId, chat } = rows[0]!;
    const insertRun = async (prompt: string, status: string, finalText: string | null) => {
      const { rows: inserted } = await db.query<{ id: string }>(
        `insert into runs (chat_id, teammate_id, trigger, prompt, status, waiting_for, final_text,
                           created_at, started_at, completed_at)
         values ($1, $2, 'user', $3, $4, $5, $6, now() - interval '11 minutes',
                 now() - interval '10 minutes',
                 case when $4 = 'completed' then now() - interval '5 minutes' end)
         returning id`,
        [chat, teammateId, prompt, status, status === "waiting" ? "approval" : null, finalText],
      );
      return inserted[0]!.id;
    };
    const done = await insertRun(
      `Write the ${word} report`,
      "completed",
      `The ${word} report is done.`,
    );
    const waiting = await insertRun("Send the report to the team", "waiting", null);
    const approvalId = randomUUID();
    const pageId = randomUUID();
    const item = (runId: string, value: Record<string, unknown>) =>
      db.query("insert into run_events (run_id, chat_id, payload) values ($1, $2, $3)", [
        runId,
        chat,
        {
          type: "item",
          item: { status: "completed", startedAt: new Date().toISOString(), ...value },
        },
      ]);
    await item(done, {
      id: "page",
      kind: "page",
      pageId,
      versionId: randomUUID(),
      version: 1,
      title: `${word} report`,
      summary: "",
    });
    await item(done, {
      id: "final",
      kind: "message",
      phase: "final",
      text: `The ${word} report is done.`,
    });
    await item(waiting, {
      id: "approval",
      kind: "approval",
      approvalId,
      title: "Email the report to the team",
      detail: "",
      decision: "pending",
      status: "running",
    });
    await db.query(
      `insert into approvals (id, run_id, teammate_id, chat_id, kind, title, detail, item_id)
       values ($1, $2, $3, $4, 'email', 'Email the report to the team', 'Three people get it.', 'approval')`,
      [approvalId, waiting, teammateId, chat],
    );
    await db.query(
      `insert into schedules (teammate_id, title, prompt, kind, cron, timezone, created_by, next_run_at)
       values ($1, $2, 'Check the news', 'cron', '0 8 * * *', 'UTC', 'user', now() + interval '1 day')`,
      [teammateId, testLabel("Morning news")],
    );

    // The dot speaks in names, in any case.
    const team = await call("list_teammates");
    expect(team.structuredContent.teammates).toContainEqual(
      expect.objectContaining({ id: teammateId, name: teammate, state: "needs_approval" }),
    );

    const status = await call("teammate_status", { teammate: teammate.toLowerCase() });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent).toMatchObject({
      current: { id: waiting, status: "waiting", waitingOn: "Email the report to the team" },
      last: { id: done, status: "completed" },
    });
    expect(status.content[0]!.text).toContain(`${teammate}: Needs your approval.`);
    expect(status.content[0]!.text).toContain(`Reply: The ${word} report is done.`);

    const result = await call("get_run", { runId: done });
    expect(result.structuredContent).toMatchObject({
      id: done,
      reply: `The ${word} report is done.`,
      pages: [{ id: pageId, title: `${word} report`, url: `${appUrl}/pages/${pageId}` }],
      url: `${appUrl}/chats/${chat}#run-${done}`,
    });

    const approvals = await call("list_approvals");
    expect(approvals.structuredContent.approvals).toContainEqual(
      expect.objectContaining({
        id: approvalId,
        kind: "email",
        teammate,
        why: "Three people get it.",
      }),
    );
    expect(approvals.content[0]!.text).toContain(
      `${teammate} wants to send an email: Email the report to the team. Three people get it.`,
    );

    const history = await call("search_history", { query: word });
    expect(history.structuredContent.results).toEqual([
      expect.objectContaining({ from: teammate, runId: done }),
    ]);

    const automations = await call("list_automations", { teammate });
    expect(automations.content[0]!.text).toContain(
      `${teammate}: ${testLabel("Morning news")}. Every day at 8:00 AM, UTC time.`,
    );

    // Every answer reads well aloud and in a message: no markdown, no tables. (A link's `#run-`
    // fragment is not markup.)
    for (const answer of [team, status, result, approvals, history, automations])
      expect(answer.content[0]!.text).not.toMatch(/[|`]|\*\*|^\s*[-+>#*]/m);

    const unknown = await call("teammate_status", { teammate: "Nobody At All" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain('There is no teammate called "Nobody At All".');
    const missing = await call("get_run", { runId: randomUUID() });
    expect(missing.isError).toBe(true);
  });

  test("ChatGPT hands work to a teammate, which does it, and the owner sees it came via ChatGPT", async ({
    page,
  }) => {
    test.skip(
      !model,
      "Set E2E_MODEL_STAND_IN=1 with the worker's OPEN_BOT_PLAN_BASE_URL pointed at the stand-in model.",
    );
    test.setTimeout(240_000);
    // The approval the last test left waiting: the owner says no, and ChatGPT passes it on.
    const approvals = await callTool("list_approvals");
    const waiting = (
      approvals.structuredContent.approvals as { id: string; teammate: string; what: string }[]
    ).find((approval) => approval.teammate === teammate);
    expect(waiting).toBeTruthy();
    const denied = await callTool("decide_approval", { approvalId: waiting!.id, decision: "deny" });
    expect(denied.isError, denied.content[0]?.text).toBeFalsy();
    expect(denied.content[0]!.text).toBe(
      `Denied for ${teammate}: ${waiting!.what}. ${teammate} won't do it.`,
    );
    const changed = await callTool("decide_approval", {
      approvalId: waiting!.id,
      decision: "approve",
    });
    expect(changed.isError).toBe(true);
    await page.goto("/approvals");
    await expect(page.getByTestId("approval-row").filter({ hasText: waiting!.what })).toContainText(
      "Denied via ChatGPT",
    );
    // That run was written by hand, so no worker ends it; end it, so the teammate's chat is free.
    await db.query(
      "update runs set status = 'interrupted', waiting_for = null, completed_at = now() where id = (select run_id from approvals where id = $1)",
      [waiting!.id],
    );

    const word = `Ibis${runTag()}`;
    const brief = `Write a two line note about the ${word} and reply with it. Don't publish anything.`;
    const requestId = randomUUID();
    const delegated = await callTool("delegate", { teammate, brief, requestId });
    expect(delegated.isError, delegated.content[0]?.text).toBeFalsy();
    const { runId, chat } = delegated.structuredContent as {
      runId: string;
      chat: { id: string };
    };
    expect(runId).toBeTruthy();
    expect(delegated.content[0]!.text).toBe(`Sent to ${teammate}. Run id ${runId}.`);

    // ChatGPT retries the call: the same message and run, not a second one.
    const again = await callTool("delegate", { teammate, brief, requestId });
    expect(again.structuredContent.runId).toBe(runId);
    const { rows: sent } = await db.query<{ via: string | null }>(
      "select via from messages where chat_id = $1 and text = $2",
      [chat.id, brief],
    );
    expect(sent).toEqual([{ via: "chatgpt" }]);

    // The owner's chat shows the brief as the owner's own message, sent via ChatGPT.
    await page.goto(`/chats/${chat.id}`);
    const message = page.getByTestId("user-message").filter({ hasText: word });
    await expect(message).toBeVisible();
    await expect(message.getByTestId("message-via")).toHaveText("via ChatGPT");

    // The teammate does the work, the chat shows the reply, and ChatGPT reads the result.
    await expect
      .poll(async () => (await callTool("get_run", { runId })).structuredContent.status, {
        timeout: 180_000,
      })
      .toBe("completed");
    const result = await callTool("get_run", { runId });
    expect(result.structuredContent).toMatchObject({
      id: runId,
      teammate,
      reply: MODEL_STAND_IN_REPLY,
      url: `${appUrl}/chats/${chat.id}#run-${runId}`,
    });
    expect(result.content[0]!.text).toContain(`Reply: ${MODEL_STAND_IN_REPLY}`);
    await expect(page.getByText(MODEL_STAND_IN_REPLY).last()).toBeVisible();
    expect(model!.requests).toBeGreaterThan(0);

    // A finished run has nothing left to stop.
    const stop = await callTool("stop_run", { runId });
    expect(stop.isError).toBe(true);
    expect(stop.content[0]!.text).toBe(
      `${teammate}'s run ${runId} already finished, so there is nothing to stop.`,
    );
  });

  test("ChatGPT subscribes to events through a callback it proves, and Settings says so", async ({
    page,
  }) => {
    const token = tokens.access_token!;
    const discovered = await chatgpt.rpc("server/discover", {}, token);
    expect(Object.keys(discovered.body.result.capabilities.extensions)).toContain(
      "io.modelcontextprotocol/events",
    );
    const listed = await chatgpt.rpc("events/list", {}, token);
    expect(listed.body.result.events.map((event: { name: string }) => event.name)).toEqual([
      "run_finished",
      "run_failed",
      "approval_requested",
      "teammate_message",
      "takeover_requested",
    ]);

    // As ChatGPT subscribes: no lifetime, no cursor, its own callback and secret.
    const subscribe = (name: string, teammates = [teammate], url = events.url) =>
      chatgpt.rpc(
        "events/subscribe",
        {
          name,
          arguments: { teammates },
          delivery: { mode: "webhook", url, secret: events.secret },
          cursor: null,
        },
        token,
      );
    const subscribed = await subscribe("run_finished");
    expect(subscribed.body.error).toBeUndefined();
    const { id, refreshBefore, cursor } = subscribed.body.result;
    expect(id).toMatch(/^sub_[0-9a-f]{32}$/);
    // ChatGPT suggests no lifetime: an hour.
    expect(Date.parse(refreshBefore)).toBeGreaterThan(Date.now() + 55 * 60_000);
    expect(Date.parse(refreshBefore)).toBeLessThanOrEqual(Date.now() + 3600_000);
    expect(cursor).toMatch(/^n1_/);
    // open-bot proved the callback is ChatGPT's first, signing its challenge with the secret.
    const challenge = await webhooks.next(
      (delivery) => delivery.path === events.path && delivery.body.type === "verification",
    );
    expect(challenge.verified).toBe(true);
    expect(challenge.headers["x-mcp-subscription-id"]).toBe(id);

    // A refresh is the same subscription; another event on the proven callback needs no challenge.
    const refreshed = await subscribe("run_finished");
    expect(refreshed.body.result.id).toBe(id);
    expect(refreshed.body.result.deliveryStatus).toMatchObject({ active: true });
    expect((await subscribe("approval_requested")).body.error).toBeUndefined();
    expect(webhooks.received.filter((delivery) => delivery.path === events.path)).toHaveLength(1);

    // Only ChatGPT's own callback host, and only teammates that exist.
    const elsewhere = await subscribe("run_finished", [teammate], "https://example.com/hook");
    expect(elsewhere.body.error.code).toBe(-32602);
    const nobody = await subscribe("run_finished", [`${teammate}x`]);
    expect(nobody.body.error.code).toBe(-32602);

    await page.goto("/settings#chatgpt-access");
    await expect(page.getByTestId("chatgpt-alerts")).toHaveText(
      "Alerts go to ChatGPT, and to your phone if it can't be reached.",
    );
  });

  test("@agent ChatGPT hears, signed, when the teammate replies", async ({ page }) => {
    test.setTimeout(6 * 60_000);
    const member = (await apiFor(page).app.state()).teammates.find(
      (entry) => entry.name === teammate,
    )!;
    await page.goto(`/chats/${member.directChatId}`);
    await sendMessage(page, "Reply with just the word DONE.");
    await waitForLastRun(page, ["completed"]);
    const delivery = await webhooks.next(
      (entry) => entry.path === events.path && entry.body.name === "run_finished",
    );
    expect(delivery.verified).toBe(true);
    expect(delivery.body.data).toMatchObject({
      title: `${teammate} replied`,
      teammateId: member.id,
      teammateName: teammate,
      chatId: member.directChatId,
    });
  });

  test("a denied request goes back to ChatGPT with access_denied", async ({ page }) => {
    const redirects = await backToChatgpt(page);
    const client = standIn.client(appUrl, callbackId("deny"));
    await client.discover();
    const authorization = client.authorize();
    const denied = await answerConsent(page, redirects, authorization, "Deny");
    // A callback id no run used before: open-bot read its metadata document from ChatGPT.
    expect(standIn.fetched).toContain(new URL(client.clientId).pathname);
    expect(`${denied.origin}${denied.pathname}`).toBe(client.redirectUri);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("state")).toBe(authorization.state);
    expect(denied.searchParams.get("iss")).toBe(origin);
    expect(denied.searchParams.get("code")).toBeNull();
  });

  test("a callback-specific ChatGPT client signs the owner in first", async ({ browser }) => {
    test.skip(!owner.password, "Set E2E_PASSWORD to sign in from a fresh browser.");
    const client = standIn.client(appUrl, callbackId("signin"));
    await client.discover();
    const authorization = client.authorize();
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const page = await context.newPage();
      await page.goto(authorization.url);
      await expect(page).toHaveURL(/\/login\?/);
      await expect(
        page.getByText("Sign in to let ChatGPT work with your teammates."),
      ).toBeVisible();
      await page.getByLabel("Email").fill(owner.email);
      await page.getByLabel("Password", { exact: true }).fill(owner.password);
      const redirects = await backToChatgpt(page);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
      await page.getByRole("button", { name: "Allow", exact: true }).click();
      await expect.poll(() => redirects.length, { timeout: 30_000 }).toBe(1);
      const code = codeFrom(redirects[0]!, client, authorization);
      const granted = await client.exchange(code, authorization.verifier);
      expect(granted.error).toBeUndefined();
      const listed = await client.rpc("tools/list", {}, granted.access_token!);
      expect(listed.body.result.tools[0].name).toBe("list_teammates");
    } finally {
      await context.close();
    }
  });

  test("a passkey sign-in hands off to the consent page too", async ({ page }) => {
    // A virtual authenticator in this tab holds the passkey this test adds, and only that one.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    const passkeyIds = async () =>
      (await db.query<{ id: string }>("select id from passkey")).rows.map((row) => row.id);
    const before = new Set(await passkeyIds());
    let added: string[] = [];
    try {
      await page.goto("/settings#passkeys");
      await page.getByRole("button", { name: "Add a passkey" }).click();
      await expect(page.getByText("Passkey added")).toBeVisible();
      added = (await passkeyIds()).filter((id) => !before.has(id));
      expect(added).toHaveLength(1);

      await page.context().clearCookies();
      const client = standIn.client(appUrl, callbackId("passkey"));
      await client.discover();
      const authorization = client.authorize();
      const redirects = await backToChatgpt(page);
      await page.goto(authorization.url);
      await expect(page).toHaveURL(/\/login\?/);
      await page.getByRole("button", { name: "Sign in with a passkey" }).click();
      await expect(page.getByRole("heading", { name: "Allow ChatGPT?" })).toBeVisible();
      await page.getByRole("button", { name: "Allow", exact: true }).click();
      await expect.poll(() => redirects.length, { timeout: 30_000 }).toBe(1);
      const code = codeFrom(redirects[0]!, client, authorization);
      expect((await client.exchange(code, authorization.verifier)).error).toBeUndefined();
    } finally {
      if (added.length) await db.query("delete from passkey where id = any($1)", [added]);
    }
  });

  test("Disconnect in Settings takes ChatGPT's access away at once", async ({ page }) => {
    // A code ChatGPT got just before Disconnect, and hasn't exchanged yet.
    const redirects = await backToChatgpt(page);
    const pending = chatgpt.authorize();
    const pendingCode = codeFrom(
      await answerConsent(page, redirects, pending, "Allow"),
      chatgpt,
      pending,
    );

    await page.goto("/settings#chatgpt-access");
    const card = page.getByTestId("chatgpt-access");
    await expect(card).toHaveAttribute("data-connected", "true");
    await expect(card).toContainText("Connected since");
    await expect(page.getByTestId("chatgpt-alerts")).toBeVisible();
    await card.getByRole("button", { name: "Disconnect" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Alerts go back to your phone.");
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expect(card).toHaveAttribute("data-connected", "false");
    await expect(card).toContainText("Not connected");
    await expect(page.getByTestId("chatgpt-alerts")).toHaveCount(0);
    expect(await chatgptClients()).toBe(0);

    // Its event subscriptions ended with it, and ChatGPT was told, signed with their secret.
    const { rows: subscriptions } = await db.query<{ count: string }>(
      "select count(*) from chatgpt_event_subscriptions where client_id like $1",
      [CHATGPT_CLIENTS],
    );
    expect(Number(subscriptions[0]?.count)).toBe(0);
    const terminated = await webhooks.next(
      (delivery) => delivery.path === events.path && delivery.body.type === "terminated",
    );
    expect(terminated.verified).toBe(true);
    expect(terminated.body.error).toMatchObject({ code: -32024 });

    // The access token's signature is still good, but open-bot no longer accepts it.
    const refused = await chatgpt.rpc("tools/list", {}, tokens.access_token!);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain('error="invalid_token"');
    const refreshed = await chatgpt.refresh(tokens.refresh_token!);
    expect(refreshed.access_token).toBeUndefined();
    expect(refreshed.error).toBeTruthy();
    const exchanged = await chatgpt.exchange(pendingCode, pending.verifier);
    expect(exchanged.access_token).toBeUndefined();
    expect(exchanged.error).toBeTruthy();
    // ChatGPT asking again may bring its client back, from its metadata document, but never the
    // owner's consent or a token.
    const { rows: granted } = await db.query<{ count: string }>(
      `select (select count(*) from oauth_provider_consent where client_id like $1)
            + (select count(*) from oauth_provider_access_token where client_id like $1)
            + (select count(*) from oauth_provider_refresh_token where client_id like $1) as count`,
      [CHATGPT_CLIENTS],
    );
    expect(Number(granted[0]?.count)).toBe(0);

    // Connecting again starts over, with the consent page, and works.
    const again = chatgpt.authorize();
    const code = codeFrom(await answerConsent(page, redirects, again, "Allow"), chatgpt, again);
    const reconnected = await chatgpt.exchange(code, again.verifier);
    expect(reconnected.error).toBeUndefined();
    const listed = await chatgpt.rpc("tools/list", {}, reconnected.access_token!);
    expect(listed.status).toBe(200);
    expect(listed.body.result.tools[0].name).toBe("list_teammates");
    await page.goto("/settings#chatgpt-access");
    await expect(card).toHaveAttribute("data-connected", "true");
  });
});
