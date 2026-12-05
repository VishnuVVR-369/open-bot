import { afterEach, describe, expect, it, vi } from "vitest";

const handler = vi.fn<(request: Request) => Promise<Response>>();
vi.mock("./auth", () => ({ auth: { handler: (request: Request) => handler(request) } }));

const { discoveryDocument, rewriteMetadata } = await import("./oauth-metadata");

const ORIGIN = "https://openbot.example";

afterEach(() => handler.mockReset());

describe("rewriteMetadata", () => {
  it("lists offline_access in the protected resource metadata, at both paths", () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/api/mcp",
    ])
      expect(
        rewriteMetadata(path, { resource: `${ORIGIN}/api/mcp`, scopes_supported: ["openbot"] }),
      ).toEqual({ resource: `${ORIGIN}/api/mcp`, scopes_supported: ["openbot", "offline_access"] });
  });

  it("drops the end-session endpoint, which is off, from the authorization server's documents", () => {
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
    ])
      expect(
        rewriteMetadata(path, {
          issuer: ORIGIN,
          scopes_supported: ["openid", "offline_access", "openbot"],
          end_session_endpoint: `${ORIGIN}/api/auth/oauth2/end-session`,
        }),
      ).toEqual({ issuer: ORIGIN, scopes_supported: ["openid", "offline_access", "openbot"] });
  });
});

describe("discoveryDocument", () => {
  it("rewrites what Better Auth answers to a GET", async () => {
    handler.mockResolvedValue(Response.json({ scopes_supported: ["openbot"] }));
    const response = await discoveryDocument(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource`),
    );
    expect(await response.json()).toEqual({ scopes_supported: ["openbot", "offline_access"] });
  });

  it("passes a HEAD request's answer through, with no body to read", async () => {
    const head = new Response(null, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    handler.mockResolvedValue(head);
    const response = await discoveryDocument(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource`, { method: "HEAD" }),
    );
    expect(response).toBe(head);
  });

  it("passes an error through", async () => {
    const missing = new Response("Not Found", { status: 404 });
    handler.mockResolvedValue(missing);
    const response = await discoveryDocument(
      new Request(`${ORIGIN}/.well-known/openid-configuration`),
    );
    expect(response).toBe(missing);
  });
});
