// Guards the environment the built-artifact boot check gives each bundle (scripts/ci/boot-artifacts.mjs):
// `pnpm test:scripts`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { NOWHERE, artifacts } from "./boot-artifacts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("artifacts", () => {
  it("points every outside address at nowhere and uses the given database and port", () => {
    for (const artifact of artifacts("/tmp/home")) {
      const env = artifact.env({ port: 4567, databaseUrl: "postgres://test/db" });
      assert.equal(env.DATABASE_URL, "postgres://test/db");
      assert.equal(env.HOME, "/tmp/home");
      assert.equal(env.NODE_ENV, "production");
      for (const [name, value] of Object.entries(env)) {
        if (!/^https?:/.test(value)) continue;
        assert.ok(
          value === NOWHERE || value === "http://127.0.0.1:4567",
          `${artifact.name} ${name} points at ${value}`,
        );
      }
    }
  });

  // Every *_URL variable an env module reads must be set here, or be one that is off when unset.
  // CHATGPT_WEBHOOK_BASE_URL is for tests only: the production artifact refuses to start with it,
  // and with no ChatGPT subscriptions on the boot's database it never sends an event.
  const OFF_WHEN_UNSET = new Set([
    "MEMORY_EMBEDDING_URL",
    "MEMORY_EXTRACTION_URL",
    "CHATGPT_WEBHOOK_BASE_URL",
  ]);
  for (const [name, envModule] of [
    ["worker", "apps/worker/src/env.ts"],
    ["pages", "apps/pages/src/env.ts"],
  ]) {
    it(`sets every address ${envModule} reads`, () => {
      const source = readFileSync(path.join(root, envModule), "utf8");
      const names = [...source.matchAll(/^\s+([A-Z][A-Z0-9_]*_URL):/gm)].map((match) => match[1]);
      assert.ok(names.length > 1, `no *_URL variables found in ${envModule}`);
      const artifact = artifacts("/tmp/home").find((entry) => entry.name === name);
      const env = artifact.env({ port: 1, databaseUrl: "postgres://test/db" });
      for (const variable of names) {
        if (OFF_WHEN_UNSET.has(variable)) assert.equal(env[variable], undefined, variable);
        else assert.ok(env[variable], `${name}: ${variable} is not set`);
      }
    });
  }
});
