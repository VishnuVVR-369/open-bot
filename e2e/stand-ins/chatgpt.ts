import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { b64url, s256 } from "./http";

/**
 * Stands in for ChatGPT connecting open-bot as a plugin: it serves ChatGPT's client metadata
 * documents (CIMD) and their signing keys, and plays the connector's OAuth client and MCP client
 * the way the real ChatGPT did against a test server on 2026-12-05. Start the web app with:
 *
 *   CHATGPT_BASE_URL=http://127.0.0.1:4797 pnpm dev
 *
 * The web app then fetches `https://chatgpt.com/oauth/...` documents from here, so client ids,
 * redirect URIs and `jwks_uri` keep ChatGPT's real values; production refuses that setting.
 * The stable document copies ChatGPT's own (`https://chatgpt.com/oauth/client.json`): a
 * `private_key_jwt` client whose keys are at `https://chatgpt.com/oauth/jwks.json`.
 */

export const CHATGPT_STAND_IN_PORT = 4797;
export const CHATGPT_STAND_IN_URL = `http://127.0.0.1:${CHATGPT_STAND_IN_PORT}`;

const CHATGPT = "https://chatgpt.com";
/** The stable client and its redirect, as ChatGPT uses them when the server sends `iss`. */
export const STABLE_CLIENT_ID = `${CHATGPT}/oauth/client.json`;
export const STABLE_REDIRECT_URI = `${CHATGPT}/connector_platform_oauth_redirect`;
/** The MCP revision ChatGPT speaks. */
export const MCP_VERSION = "2026-07-28";

/** A callback-specific client, ChatGPT's fallback for servers that don't send `iss`. */
export function callbackClient(callbackId: string) {
  return {
    clientId: `${CHATGPT}/oauth/${callbackId}/client.json`,
    redirectUri: `${CHATGPT}/connector/oauth/${callbackId}`,
  };
}

export class ChatgptStandIn {
  private server: http.Server | null = null;
  private readonly key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private readonly kid = randomUUID();
  /** Paths of every document the web app fetched, in order. */
  fetched: string[] = [];

  constructor(readonly origin = CHATGPT_STAND_IN_URL) {}

  async start() {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(Number(new URL(this.origin).port), "127.0.0.1", resolve);
    });
  }

  async close() {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
    this.server = null;
  }

  /** ChatGPT's connector for one open-bot, as the stable client or a callback-specific one. */
  client(appUrl: string, callbackId?: string) {
    const ids = callbackId
      ? callbackClient(callbackId)
      : { clientId: STABLE_CLIENT_ID, redirectUri: STABLE_REDIRECT_URI };
    return new ChatgptClient(appUrl, ids.clientId, ids.redirectUri, (aud) =>
      this.assertion(ids.clientId, aud),
    );
  }

  /** A `private_key_jwt` client assertion (RFC 7523), signed with the documents' key. */
  private assertion(clientId: string, audience: string) {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.kid }));
    const payload = b64url(
      JSON.stringify({
        iss: clientId,
        sub: clientId,
        aud: audience,
        jti: randomUUID(),
        iat: now,
        exp: now + 60,
      }),
    );
    const signature = createSign("RSA-SHA256")
      .update(`${header}.${payload}`)
      .sign(this.key.privateKey)
      .toString("base64url");
    return `${header}.${payload}.${signature}`;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const path = new URL(req.url ?? "/", this.origin).pathname;
    this.fetched.push(path);
    // Client metadata documents are cached for 5 minutes, as chatgpt.com serves them; the web app
    // fetches each one at most 30 times a minute (cimd's limit per origin), and the suite asks for
    // more than that. The keys change with each run of the stand-in, so they are never cached.
    const json = (body: unknown, cacheControl = "public, max-age=300") => {
      res.writeHead(200, { "content-type": "application/json", "cache-control": cacheControl });
      res.end(JSON.stringify(body));
    };
    if (path === "/oauth/jwks.json")
      return json(
        {
          keys: [
            {
              ...this.key.publicKey.export({ format: "jwk" }),
              kid: this.kid,
              alg: "RS256",
              use: "sig",
            },
          ],
        },
        "no-store",
      );
    if (path === "/oauth/client.json")
      return json(this.document(STABLE_CLIENT_ID, STABLE_REDIRECT_URI));
    const callback = /^\/oauth\/([A-Za-z0-9_-]+)\/client\.json$/.exec(path);
    if (callback) {
      const ids = callbackClient(callback[1]!);
      return json(this.document(ids.clientId, ids.redirectUri));
    }
    res.writeHead(404);
    res.end();
  }

  /** ChatGPT's document, field for field. */
  private document(clientId: string, redirectUri: string) {
    return {
      client_id: clientId,
      client_uri: `${CHATGPT}/`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      grant_types: [
        "authorization_code",
        "refresh_token",
        "urn:ietf:params:oauth:grant-type:jwt-bearer",
      ],
      response_types: ["code"],
      client_name: "ChatGPT",
      logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
      token_endpoint_auth_signing_alg: "RS256",
      jwks_uri: `${CHATGPT}/oauth/jwks.json`,
    };
  }
}

export interface Discovery {
  challenge: {
    status: number;
    header: string | null;
    resourceMetadata: string | null;
    scope: string | null;
  };
  resource: { resource: string; authorization_servers: string[]; scopes_supported?: string[] };
  server: Record<string, unknown> & {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    revocation_endpoint?: string;
    scopes_supported?: string[];
  };
  openid: Record<string, unknown> | null;
}

export interface Tokens {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/** One authorization request: the URL to open, and what the token request needs from it. */
export interface Authorization {
  url: string;
  state: string;
  verifier: string;
}

/** ChatGPT's connector talking to one open-bot: discovery, OAuth with PKCE, then MCP. */
export class ChatgptClient {
  discovery: Discovery | null = null;
  private nextId = 1;

  constructor(
    readonly appUrl: string,
    readonly clientId: string,
    readonly redirectUri: string,
    private readonly sign: (audience: string) => string,
  ) {}

  get mcpUrl() {
    return `${this.appUrl}/api/mcp`;
  }

  /** What ChatGPT does first: an unauthenticated POST, then the documents the 401 points to. */
  async discover(): Promise<Discovery> {
    const anon = await fetch(this.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Python aiohttp" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "server/discover", params: {} }),
    });
    const header = anon.headers.get("www-authenticate");
    const challenge = {
      status: anon.status,
      header,
      resourceMetadata: /resource_metadata="([^"]+)"/.exec(header ?? "")?.[1] ?? null,
      scope: /scope="([^"]+)"/.exec(header ?? "")?.[1] ?? null,
    };
    const resource = await (
      await fetch(
        challenge.resourceMetadata ?? `${this.appUrl}/.well-known/oauth-protected-resource`,
      )
    ).json();
    const issuer = resource.authorization_servers[0];
    const server = await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json();
    const openidResponse = await fetch(`${issuer}/.well-known/openid-configuration`);
    const openid = openidResponse.ok ? await openidResponse.json() : null;
    this.discovery = { challenge, resource, server, openid };
    return this.discovery;
  }

  private get found(): Discovery {
    if (!this.discovery) throw new Error("Run discover() first");
    return this.discovery;
  }

  /** The authorization URL, with PKCE (S256), `state` and `resource`, as ChatGPT builds it. */
  authorize(scope = this.found.challenge.scope ?? "openbot"): Authorization {
    const verifier = randomBytes(32).toString("base64url");
    const state = `oauth_s_${randomBytes(16).toString("hex")}`;
    const url = new URL(this.found.server.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope,
      code_challenge: s256(verifier),
      code_challenge_method: "S256",
      resource: this.found.resource.resource,
      state,
    }).toString();
    return { url: url.toString(), state, verifier };
  }

  /** The code exchange, authenticated with a client assertion as ChatGPT's document declares. */
  exchange(code: string, verifier: string): Promise<Tokens> {
    return this.token({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri,
      code_verifier: verifier,
      resource: this.found.resource.resource,
    });
  }

  refresh(refreshToken: string): Promise<Tokens> {
    return this.token({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      resource: this.found.resource.resource,
    });
  }

  private async token(body: Record<string, string>): Promise<Tokens> {
    const endpoint = this.found.server.token_endpoint;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        "user-agent": "openai-connectors-oauth/1.0",
      },
      body: new URLSearchParams({
        ...body,
        client_id: this.clientId,
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: this.sign(endpoint),
      }),
    });
    return (await response.json()) as Tokens;
  }

  /** One MCP 2026-07-28 request, with ChatGPT's headers and per-request `_meta`. */
  async rpc(method: string, params: Record<string, unknown>, accessToken: string) {
    const response = await fetch(this.mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${accessToken}`,
        "mcp-protocol-version": MCP_VERSION,
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
        "user-agent": "openai-mcp/1.0.0",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "openai-mcp", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
            "openai/subject": "v1/stand-in-subject",
            ...(params._meta as object | undefined),
          },
        },
      }),
    });
    const text = await response.text();
    const body = parseRpc(text, response.headers.get("content-type"));
    return { status: response.status, headers: response.headers, body };
  }
}

/** A JSON-RPC reply, sent as JSON or as one SSE event. */
function parseRpc(text: string, contentType: string | null) {
  if (!text) return null;
  if (contentType?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .at(-1);
    return data ? JSON.parse(data) : null;
  }
  return JSON.parse(text);
}

/** A short, unique callback id, as ChatGPT gives each connector. */
export const callbackId = (tag: string) =>
  `e2e-${tag}-${createHash("sha256").update(randomBytes(8)).digest("hex").slice(0, 12)}`;
