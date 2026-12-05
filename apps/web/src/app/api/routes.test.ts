import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");

/**
 * Routes that take writes without the owner's cookies, so a page on another site has nothing to
 * borrow. Every other route that takes a write goes through `crossSiteRefusal`, directly or by
 * `authed()`.
 */
const NOT_COOKIE_AUTHENTICATED: Record<string, string> = {
  "api/auth/[...all]": "Better Auth checks the origin of its own writes (trustedOrigins)",
  "api/egress/device/push-token": "the phone's device token, sent as a bearer header",
  "api/egress/device/token": "the phone's device token, sent as a bearer header",
  "api/egress/device/unavailable": "the phone's device token, sent as a bearer header",
  "api/hooks/[token]": "a webhook, authenticated by the secret in its path",
  "api/inbound/email/[token]": "the email provider, authenticated by the secret in its path",
  "api/mcp": "ChatGPT, with an OAuth access token as a bearer header",
};

/**
 * Routes that don't check the Android build's number, each for its reason. Every other route
 * answers a build that wasn't made for this server with `mobileVersionRefusal` before anything
 * else, on every method, directly or by `authed()`: a route that reads the owner's session
 * itself, as the stream does, would otherwise serve a build the rest of the API refuses.
 */
const NOT_VERSION_CHECKED: Record<string, string> = {
  ".well-known/assetlinks.json": "a public file Android reads to verify app links: no session",
  ".well-known/oauth-authorization-server": "public OAuth discovery for ChatGPT: no session",
  ".well-known/openid-configuration": "public OAuth discovery for ChatGPT: no session",
  ".well-known/oauth-protected-resource": "public OAuth discovery for ChatGPT: no session",
  ".well-known/oauth-protected-resource/api/mcp": "public OAuth discovery for ChatGPT: no session",
  "api/accounts/[provider]/callback":
    "a browser GET: the provider sends the owner's browser back here, and the phone never calls it",
  "api/egress/device/push-token":
    "the phone connection's own credential (its device token), not the owner's session",
  "api/egress/device/token":
    "the phone connection's own credential (its device token), not the owner's session",
  "api/egress/device/unavailable":
    "the phone connection's own credential (its device token), not the owner's session",
  "api/hooks/[token]": "a webhook's sender, authenticated by the secret in its path",
  "api/inbound/email/[token]": "the email provider, authenticated by the secret in its path",
  "api/mcp": "ChatGPT's own credential (an OAuth access token), not the owner's session",
};

const METHODS = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

interface Handler {
  method: string;
  /** Refuses a write from another site (`crossSiteRefusal`). */
  checked: boolean;
  /** Refuses an Android build that wasn't made for this server (`mobileVersionRefusal`). */
  versioned: boolean;
}

/**
 * Each HTTP method a route file exports, however it's exported, and which refusals that handler
 * makes. It makes one when it's `authed(...)`, which makes both, or a function that calls the
 * refusal, or a name for one declared in the same file, or what a wrapper declared in the same
 * file returns when the wrapper calls it. Anything else, like a handler imported from elsewhere,
 * counts as not.
 */
function handlers(source: string): Handler[] {
  const file = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true);
  const locals = new Map<string, ts.Node>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name)
      locals.set(statement.name.text, statement);
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          locals.set(declaration.name.text, declaration.initializer);
  }

  const calls = (refusal: string, node: ts.Node): boolean =>
    (ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === refusal) ||
    (ts.forEachChild(node, (child) => calls(refusal, child) || undefined) ?? false);

  const makes = (refusal: string, node: ts.Node | undefined, seen = new Set<string>()): boolean => {
    if (!node) return false;
    if (ts.isIdentifier(node)) {
      if (seen.has(node.text)) return false;
      return makes(refusal, locals.get(node.text), new Set(seen).add(node.text));
    }
    if (ts.isCallExpression(node)) {
      if (!ts.isIdentifier(node.expression)) return false;
      // `authed(handler)`, or a wrapper of this file's own, like the sign-in route's.
      return node.expression.text === "authed" || makes(refusal, node.expression, seen);
    }
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))
      return node.body !== undefined && calls(refusal, node.body);
    return false;
  };
  const handler = (method: string, node: ts.Node | undefined): Handler => ({
    method,
    checked: makes("crossSiteRefusal", node),
    versioned: makes("mobileVersionRefusal", node),
  });

  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  const found: Handler[] = [];
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && exported(statement))
      found.push(handler(statement.name.text, statement));
    if (ts.isVariableStatement(statement) && exported(statement))
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          found.push(handler(declaration.name.text, declaration.initializer));
        // `export const { GET, POST } = handler`: whatever made them, it isn't a check here.
        if (ts.isObjectBindingPattern(declaration.name))
          for (const element of declaration.name.elements)
            if (ts.isIdentifier(element.name)) found.push(handler(element.name.text, undefined));
      }
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    )
      for (const element of statement.exportClause.elements)
        found.push(
          handler(
            element.name.text,
            // `export { x } from "./elsewhere"` can't be seen from here.
            statement.moduleSpecifier ? undefined : (element.propertyName ?? element.name),
          ),
        );
  }
  return found.filter((handler) => METHODS.has(handler.method));
}

/** The methods a route file exports without checking the Android build's number. */
function unversioned(source: string): string[] {
  return handlers(source)
    .filter((handler) => !handler.versioned)
    .map((handler) => handler.method);
}

/** The write methods a route file exports without refusing other sites. */
function uncheckedWrites(source: string): string[] {
  return handlers(source)
    .filter((handler) => !SAFE.has(handler.method) && !handler.checked)
    .map((handler) => handler.method);
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name === "route.ts" ? [path] : [];
  });
}

const routes = routeFiles(APP).map((file) => {
  const source = readFileSync(file, "utf8");
  return {
    route: relative(APP, file).replace(/\/route\.ts$/, ""),
    methods: handlers(source).map((handler) => handler.method),
    unchecked: uncheckedWrites(source),
    unversioned: unversioned(source),
  };
});

describe("telling checked writes from unchecked ones", () => {
  it("checks each handler on its own, not the file", () => {
    const source = `
      export const GET = authed(read);
      export const POST = write;`;
    expect(uncheckedWrites(source)).toEqual(["POST"]);
  });

  it("sees writes exported under another name", () => {
    expect(
      uncheckedWrites(`const write = async () => new Response(); export { write as POST };`),
    ).toEqual(["POST"]);
    expect(uncheckedWrites(`export { POST } from "./elsewhere";`)).toEqual(["POST"]);
  });

  it("counts authed() and a crossSiteRefusal call, through local names", () => {
    const source = `
      async function handle(request) {
        const refused = crossSiteRefusal(request);
        if (refused) return refused;
        return new Response();
      }
      const guarded = handle;
      export const POST = guarded;
      export { handle as PATCH };
      export const PUT = authed(async (request) => new Response());
      export async function DELETE(request) { return new Response(); }`;
    expect(uncheckedWrites(source)).toEqual(["DELETE"]);
  });
});

describe("telling routes that check the Android build's number from ones that don't", () => {
  it("counts authed() and a mobileVersionRefusal call, on reads as on writes", () => {
    const source = `
      export const PUT = authed(async (request) => new Response());
      export async function GET(request) {
        const refused = mobileVersionRefusal(request);
        if (refused) return refused;
        const session = await sessionOrNull();
        return new Response();
      }`;
    expect(unversioned(source)).toEqual([]);
  });

  it("sees a route that reads the session itself without the check", () => {
    const source = `
      export async function GET(request) {
        const session = await sessionOrNull();
        if (!session) return new Response("Sign in first.", { status: 401 });
        return new Response();
      }
      export async function POST(request) {
        const refused = crossSiteRefusal(request);
        if (refused) return refused;
        return new Response();
      }`;
    expect(unversioned(source)).toEqual(["GET", "POST"]);
  });

  it("follows a wrapper declared in the same file, and no other", () => {
    const source = `
      const versioned = (handler) => (request) => mobileVersionRefusal(request) ?? handler(request);
      const plain = (handler) => (request) => handler(request);
      export const GET = versioned(handlers.GET);
      export const POST = plain(handlers.POST);
      export const PUT = deviceRoute(async (device) => new Response());`;
    expect(unversioned(source)).toEqual(["POST", "PUT"]);
  });
});

describe("routes that take writes", () => {
  it("finds the routes", () => {
    expect(routes.find((r) => r.route === "api/rpc/[[...rest]]")?.methods).toEqual(["GET", "POST"]);
    expect(routes.find((r) => r.route === "api/auth/[...all]")?.methods).toEqual(["GET", "POST"]);
  });

  it("refuse other sites, unless they don't use the owner's cookies", () => {
    const unchecked = routes
      .filter((r) => r.unchecked.length > 0 && !(r.route in NOT_COOKIE_AUTHENTICATED))
      .map((r) => `${r.route}: ${r.unchecked.join(", ")}`);
    expect(unchecked).toEqual([]);
  });

  it("list only routes that still exist and take writes", () => {
    const writes = new Set(
      routes.filter((r) => r.methods.some((m) => !SAFE.has(m))).map((r) => r.route),
    );
    expect(Object.keys(NOT_COOKIE_AUTHENTICATED).filter((route) => !writes.has(route))).toEqual([]);
  });
});

describe("every route", () => {
  it("finds the routes that check for themselves", () => {
    for (const route of ["api/stream", "api/rpc/[[...rest]]", "api/auth/[...all]"])
      expect(routes.find((r) => r.route === route)?.unversioned, route).toEqual([]);
  });

  it("checks the Android build's number, unless it's listed with its reason", () => {
    const unversioned = routes
      .filter((r) => r.unversioned.length > 0 && !(r.route in NOT_VERSION_CHECKED))
      .map((r) => `${r.route}: ${r.unversioned.join(", ")}`);
    expect(unversioned).toEqual([]);
  });

  it("is listed only while it exists and doesn't check", () => {
    const unchecked = new Set(routes.filter((r) => r.unversioned.length > 0).map((r) => r.route));
    expect(Object.keys(NOT_VERSION_CHECKED).filter((route) => !unchecked.has(route))).toEqual([]);
  });
});
