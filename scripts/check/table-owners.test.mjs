// Keeps packages/db/src/owners.ts honest for the `open-bot/table-owners` lint rule: every table has
// an owner that exists, and every module sharing columns really writes them.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { ESLint } from "eslint";
import { TABLE_OWNERS } from "../../packages/db/src/owners.ts";
import openBot from "../lint/plugin.mjs";
import { TABLE_NAMES } from "../lint/table-owners.mjs";

/** The tables the files matching `pattern` write, owner or not. */
const writes = new ESLint({
  overrideConfig: {
    files: ["**/*.ts", "**/*.tsx"],
    plugins: { "open-bot": openBot },
    rules: { "open-bot/table-owners": "off", "open-bot/table-writes": "error" },
  },
});
async function tablesWrittenBy(pattern) {
  const tables = new Set();
  for (const result of await writes.lintFiles([pattern]))
    for (const m of result.messages)
      if (m.ruleId === "open-bot/table-writes") tables.add(m.message);
  return tables;
}

test("every table in the schema has an owner, and nothing else does", () => {
  assert.deepEqual(Object.keys(TABLE_OWNERS).sort(), [...TABLE_NAMES.values()].sort());
});

test("every module sharing columns really writes the table", async () => {
  const stale = [];
  for (const [table, owner] of Object.entries(TABLE_OWNERS)) {
    for (const path of (owner.shared ?? []).map((s) => s.by)) {
      if (!existsSync(path)) stale.push(`${table}: ${path} does not exist`);
      else if (!(await tablesWrittenBy(path.endsWith("/") ? `${path}**/*.ts` : path)).has(table))
        stale.push(`${table}: ${path} no longer writes it; remove it`);
    }
  }
  assert.deepEqual(stale, []);
});

test("every owner exists", () => {
  const missing = Object.entries(TABLE_OWNERS)
    .filter(([, owner]) => !existsSync(owner.owner))
    .map(([table, owner]) => `${table}: ${owner.owner}`);
  assert.deepEqual(missing, []);
});

test("the owners file names no runtime imports, so ESLint can load it", () => {
  const source = readFileSync("packages/db/src/owners.ts", "utf8");
  assert.doesNotMatch(source, /^import (?!type )/m);
});
