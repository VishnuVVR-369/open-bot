import { testDatabase, testDatabaseServer } from "@open-bot/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = testDatabaseServer();

const STABLE = "https://chatgpt.com/oauth/client.json";
const CALLBACK = "https://chatgpt.com/oauth/cb_123/client.json";
/** A client that isn't ChatGPT; none can register today, but Disconnect must leave one alone. */
const OTHER = "https://other.example/oauth/client.json";
const OWNER = "owner";

const at = (iso: string) => new Date(iso);

/** ChatGPT's access as Settings shows it, the consent check `/api/mcp` makes, and Disconnect. */
describe.skipIf(!url)("ChatGPT access", () => {
  const database = testDatabase(url);

  beforeAll(async () => {
    await database.create();
    process.env.DATABASE_URL = database.url;
    const { db } = await import("@/lib/server/db");
    const schema = await import("@open-bot/db/schema");
    await db.insert(schema.user).values({ id: OWNER, name: "Owner", email: "owner@example.test" });
    await db.insert(schema.oauthProviderClient).values(
      [STABLE, CALLBACK, OTHER].map((clientId) => ({
        id: clientId,
        clientId,
        redirectUris: ["https://example.test/callback"],
      })),
    );
    await db.insert(schema.oauthProviderConsent).values([
      {
        id: "c1",
        clientId: STABLE,
        userId: OWNER,
        scopes: ["openbot"],
        createdAt: at("2026-12-02T10:00:00Z"),
      },
      {
        id: "c2",
        clientId: CALLBACK,
        userId: OWNER,
        scopes: ["openbot"],
        createdAt: at("2026-12-01T09:00:00Z"),
      },
      {
        id: "c3",
        clientId: OTHER,
        userId: OWNER,
        scopes: ["openbot"],
        createdAt: at("2026-11-01T09:00:00Z"),
      },
    ]);
    const refresh = (id: string, clientId: string, createdAt: string) => ({
      id,
      token: `hash-${id}`,
      clientId,
      userId: OWNER,
      scopes: ["openbot", "offline_access"],
      createdAt: at(createdAt),
    });
    await db.insert(schema.oauthProviderRefreshToken).values([
      refresh("r1", STABLE, "2026-12-04T08:00:00Z"),
      refresh("r2", CALLBACK, "2026-12-05T07:00:00Z"),
      // Later than ChatGPT's, so "last active" shows it only if it counts other clients.
      refresh("r3", OTHER, "2026-12-05T12:00:00Z"),
    ]);
    // Codes waiting to be exchanged, as Better Auth keeps them, and a row that isn't a code.
    const code = (id: string, clientId: string) => ({
      id,
      identifier: `hash-${id}`,
      value: JSON.stringify({
        type: "authorization_code",
        query: { response_type: "code", client_id: clientId, redirect_uri: "https://x.test/cb" },
        userId: OWNER,
      }),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    await db
      .insert(schema.verification)
      .values([
        code("v1", STABLE),
        code("v2", CALLBACK),
        code("v3", OTHER),
        { id: "v4", identifier: "passkey-challenge", value: "not json", expiresAt: new Date() },
      ]);
    await db.insert(schema.oauthProviderAccessToken).values([
      { id: "a1", clientId: STABLE, userId: OWNER, refreshId: "r1", scopes: ["openbot"] },
      { id: "a3", clientId: OTHER, userId: OWNER, refreshId: "r3", scopes: ["openbot"] },
    ]);
  });

  afterAll(async () => {
    const { pool } = await import("@/lib/server/db");
    await pool.end();
    await database.drop();
  });

  it("shows ChatGPT as connected since its first consent, active at its last refresh", async () => {
    const { getChatgptAccess } = await import("./queries");
    expect(await getChatgptAccess()).toEqual({
      connected: true,
      connectedAt: "2026-12-01T09:00:00.000Z",
      lastActiveAt: "2026-12-05T07:00:00.000Z",
      alertsToChatgpt: false,
    });
  });

  it("says alerts go to ChatGPT only while a ChatGPT client with consent is subscribed", async () => {
    const { db } = await import("@/lib/server/db");
    const { chatgptEventSubscriptions } = await import("@open-bot/db/schema");
    const { getChatgptAccess } = await import("./queries");
    const subscription = (id: string, clientId: string, refreshBefore: Date) => ({
      id,
      clientId,
      userId: OWNER,
      event: "run_finished" as const,
      arguments: {},
      callbackUrl: "https://connectors.api.openai.com/webhook/mcp-events/x",
      secretEncrypted: "sealed",
      refreshBefore,
    });
    const alerts = async () => (await getChatgptAccess()).alertsToChatgpt;
    // Lapsed, or another client's: neither listens for the owner.
    await db
      .insert(chatgptEventSubscriptions)
      .values([
        subscription("sub_lapsed", STABLE, at("2026-12-01T00:00:00Z")),
        subscription("sub_other", OTHER, new Date(Date.now() + 60 * 60_000)),
      ]);
    expect(await alerts()).toBe(false);
    await db
      .insert(chatgptEventSubscriptions)
      .values(subscription("sub_live", CALLBACK, new Date(Date.now() + 60 * 60_000)));
    expect(await alerts()).toBe(true);
  });

  it("honors a token only for a ChatGPT client that holds the owner's consent", async () => {
    const { hasChatgptConsent } = await import("./queries");
    expect(await hasChatgptConsent(STABLE, OWNER)).toBe(true);
    expect(await hasChatgptConsent(CALLBACK, OWNER)).toBe(true);
    expect(await hasChatgptConsent(OTHER, OWNER)).toBe(false);
    expect(await hasChatgptConsent(STABLE, "someone-else")).toBe(false);
    expect(await hasChatgptConsent("https://chatgpt.com/oauth/cb_999/client.json", OWNER)).toBe(
      false,
    );
  });

  it("Disconnect removes every ChatGPT client with its consent, tokens and codes, and nothing else", async () => {
    const { revokeChatgptClients } = await import("@/lib/server/auth");
    const { getChatgptAccess, hasChatgptConsent } = await import("./queries");
    const { pool } = await import("@/lib/server/db");
    expect(await revokeChatgptClients()).toBe(2);

    const left = async (table: string) =>
      (
        await pool.query<{ client_id: string }>(`select client_id from ${table} order by 1`)
      ).rows.map((row) => row.client_id);
    expect(await left("oauth_provider_client")).toEqual([OTHER]);
    expect(await left("oauth_provider_consent")).toEqual([OTHER]);
    expect(await left("oauth_provider_refresh_token")).toEqual([OTHER]);
    expect(await left("oauth_provider_access_token")).toEqual([OTHER]);
    // A code issued just before Disconnect can't be exchanged after it.
    const verifications = await pool.query<{ id: string }>(
      "select id from verification order by 1",
    );
    expect(verifications.rows.map((row) => row.id)).toEqual(["v3", "v4"]);

    expect(await getChatgptAccess()).toEqual({
      connected: false,
      connectedAt: null,
      lastActiveAt: null,
      alertsToChatgpt: false,
    });
    expect(await hasChatgptConsent(STABLE, OWNER)).toBe(false);
    expect(await revokeChatgptClients()).toBe(0);
  });
});
