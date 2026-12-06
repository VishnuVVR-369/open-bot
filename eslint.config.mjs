import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { builtinModules } from "node:module";
import tseslint from "typescript-eslint";
import { ENV_EXCEPTIONS, ENV_MODULES } from "./scripts/lint/env-modules.mjs";
import openBot from "./scripts/lint/plugin.mjs";

/**
 * Node's built-in modules, bare or `node:` prefixed, with any subpath (`fs/promises`), but not a
 * package whose name only starts with one (`path-to-regexp`). `\x2F` is "/", which a selector regex
 * can't contain.
 */
const NODE_BUILTIN = `^(node:.*|(${builtinModules.filter((name) => !name.includes("/")).join("|")})(\\x2F.*)?)$`;

/**
 * The ways code loads a module by a fixed source that `no-restricted-imports` doesn't see: dynamic
 * `import()` and `require()`, each with a string literal or a template literal with no `${}`.
 * `value` is an esquery attribute test, `="name"` or `=/regex/`.
 */
const LOADS = (value) => [
  `ImportExpression[source.value${value}]`,
  `ImportExpression[source.type="TemplateLiteral"][source.expressions.length=0][source.quasis.0.value.cooked${value}]`,
  `CallExpression[callee.type="Identifier"][callee.name="require"][arguments.0.value${value}]`,
  `CallExpression[callee.type="Identifier"][callee.name="require"][arguments.0.type="TemplateLiteral"][arguments.0.expressions.length=0][arguments.0.quasis.0.value.cooked${value}]`,
];

/**
 * Bans import sources: in static imports and re-exports, and in `import()` and `require()` with a
 * fixed source (see LOADS). Each ban is an exact `name` or a `regex`; a regex must not contain
 * "/", which ends a selector regex.
 */
function forbidImports(bans) {
  const names = bans.filter((ban) => ban.name);
  const patterns = bans.filter((ban) => ban.regex);
  return {
    "no-restricted-imports": ["error", { paths: names, patterns }],
    "no-restricted-syntax": [
      "error",
      ...bans.flatMap(({ name, regex, message }) =>
        LOADS(name ? `=${JSON.stringify(name)}` : `=/${regex}/`).map((selector) => ({
          selector,
          message,
        })),
      ),
    ],
  };
}

/** Code that can run on a phone or in the browser, besides the server files below. */
const CLIENT_FILES = [
  "apps/mobile/**/*.{ts,tsx}",
  "packages/api/**/*.ts",
  "apps/web/src/**/*.{ts,tsx}",
];
/** The web app's server code. */
const WEB_SERVER_FILES = [
  "apps/web/src/lib/server/**",
  "apps/web/src/app/api/**",
  "apps/web/src/features/*/server/**",
  "apps/web/src/features/*/server.ts",
  "apps/web/src/instrumentation-node.ts",
];
/** Files among CLIENT_FILES that only ever run in Node: tests, their `*.testing` helpers and config. */
const CLIENT_NODE_FILES = [
  "apps/mobile/**/*.{test,testing}.{ts,tsx}",
  "packages/api/**/*.{test,testing}.ts",
  "apps/web/src/**/*.{test,testing}.{ts,tsx}",
  "apps/web/src/test/**",
  "apps/mobile/app.config.ts",
];
/**
 * Code among CLIENT_FILES that may use Node (CLIENT_NODE_FILES) and that shipped code must not
 * import, or Node would reach the client through it: `*.testing` helpers, `test` folders (the web
 * app's API harness) and Expo's `app.config.ts`. apps/mobile/src/testing is not test code: a
 * development build loads it on the phone, so it keeps the client bans. Static imports match these
 * regexes without regard to case and `import()`/`require()` with it, so name files in lower case.
 */
const TEST_CODE_BANS = [
  {
    regex: "(^|\\x2F)[^\\x2F]*\\.testing(\\.[cm]?[jt]sx?)?$",
    message: "A *.testing helper runs only in tests and may use Node. Import it from a test.",
  },
  {
    regex: "(^|\\x2F)test(\\x2F.*)?$",
    message: "A test folder runs only in tests and may use Node. Import it from a test.",
  },
  {
    regex: "(^|\\x2F)app\\.config(\\.ts)?$",
    message: "app.config.ts runs in Node when Expo builds. Read its values with expo-constants.",
  },
];
/** Packages, or parts of one, that hold server-only code. */
const SERVER_PACKAGE_BANS = [
  {
    name: "@open-bot/domain/server",
    message: "@open-bot/domain/server is Node-only. Use it from server code.",
  },
  {
    regex: "^@open-bot.integrations(\\W.*)?$",
    message: "@open-bot/integrations is Node-only. Use it from server code.",
  },
];
/** Node itself and the packages that need it: none of them runs on a phone or in a browser. */
const NODE_ONLY_BANS = [
  {
    regex: NODE_BUILTIN,
    message: "Node's modules don't run on a phone or in the browser. Use them from server code.",
  },
  {
    regex: "^@open-bot.(db|memory|agent|egress|page-kit.serve)(\\x2F.*)?$",
    message:
      "This package is Node-only (the database, memory, the Codex client, egress, page serving). " +
      "Use it from server code, and reach it from the client through the API.",
  },
  {
    regex: "^(pg|drizzle-orm|ws)(\\x2F.*)?$",
    message: "This package is Node-only. Use it from server code.",
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/.next-*/**",
      "apps/site/out/**",
      "apps/site/.media/**",
      "**/dist/**",
      "**/release/**",
      "**/drizzle/**",
      "**/next-env.d.ts",
      "packages/agent/src/protocol/**",
      "apps/web/src/components/ui/**",
      "playwright-report/**",
      "test-results/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/.expo/**",
      // Generated by `build:viewer` (CI runs `check:viewer`); never edited by hand.
      "apps/mobile/src/computer/viewer-html.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    files: [
      "apps/web/**/*.tsx",
      "apps/web/**/*.ts",
      "apps/site/**/*.tsx",
      "apps/site/**/*.ts",
      "apps/mobile/**/*.tsx",
      "apps/mobile/**/*.ts",
    ],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // @open-bot/domain runs in browsers and React Native; only its server folder may use Node.
    files: ["packages/domain/src/**/*.ts"],
    ignores: ["packages/domain/src/server/**"],
    rules: forbidImports([
      {
        regex: NODE_BUILTIN,
        message: "packages/domain is isomorphic. Put Node-only code in src/server.",
      },
      {
        regex: "(^|\\W)server(\\W.*)?$",
        message: "packages/domain is isomorphic and must not import its Node-only server folder.",
      },
    ]),
  },
  {
    // @open-bot/chat-core is shared by the web app and the phone app, so it can only use what both
    // can run: no Node, no platform UI, and no server-side packages.
    files: ["packages/chat-core/src/**/*.ts"],
    rules: forbidImports([
      {
        regex: NODE_BUILTIN,
        message: "packages/chat-core runs in the browser and in React Native; it can't use Node.",
      },
      {
        regex:
          "^(react-native|react-dom|next|expo|lucide-react|@react-native|@expo|@notifee)(\\W.*)?$",
        message: "packages/chat-core is platform-free. Render in the apps; return data from here.",
      },
      {
        regex: "^@open-bot.(db|integrations|memory|agent|egress|domain.server)(\\W.*)?$",
        message: "packages/chat-core is client code and can't use server-only packages.",
      },
    ]),
  },
  {
    // Code that can run on a phone or in the browser can't load Node or a server-only package.
    // Web server code lives in lib/server, API routes and each feature's server side; everything
    // else may reach the client. packages/api is imported by the phone app too.
    files: CLIENT_FILES,
    ignores: [...WEB_SERVER_FILES, ...CLIENT_NODE_FILES],
    rules: forbidImports([...SERVER_PACKAGE_BANS, ...NODE_ONLY_BANS, ...TEST_CODE_BANS]),
  },
  {
    // Tests, the web app's API test harness and Expo's config run in Node, so they may use Node and
    // the database, but still not the server halves the client bans name.
    files: CLIENT_NODE_FILES,
    ignores: WEB_SERVER_FILES,
    rules: forbidImports(SERVER_PACKAGE_BANS),
  },
  {
    // Each app reads the environment in one env module (scripts/lint/env-modules.mjs), and packages
    // take their settings as arguments, so a setting has one place to look and a stand-in is one
    // setting in each app.
    files: ["apps/**/*.{ts,tsx,mts,js,mjs}", "packages/**/*.{ts,tsx,mts,js,mjs}"],
    ignores: [...ENV_MODULES.map((module) => module.path), ...ENV_EXCEPTIONS],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message:
            "Read it in the app's env module (scripts/lint/env-modules.mjs lists them); packages take it as an argument.",
        },
      ],
    },
  },
  {
    // Only a table's owner writes it (packages/db/src/owners.ts). Tests, seeds and stand-ins set
    // up whatever rows they need.
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.ts"],
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "apps/*/scripts/**",
      "packages/db/src/testing.ts",
      "apps/worker/src/testing/**",
      "apps/web/src/test/**",
      "packages/db/src/migrate.ts",
    ],
    plugins: { "open-bot": openBot },
    rules: { "open-bot/table-owners": "error" },
  },
  {
    // Workspace code is imported by package name, through the package's `exports`, never by path
    // (scripts/lint/workspace-imports.mjs). That an app never imports another app is checked by
    // `pnpm check:imports`.
    files: [
      "apps/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "packages/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "tools/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "e2e/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
    ],
    plugins: { "open-bot": openBot },
    rules: { "open-bot/workspace-imports": "error" },
  },
  {
    // Expo config plugins run in Node as CommonJS.
    files: ["apps/mobile/plugins/**/*.js", "apps/mobile/modules/*/app.plugin.js"],
    languageOptions: { sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
