// Keeps the ChatGPT plugin package (integrations/chatgpt-plugin) loadable and in step with the
// server it describes: the manifests have the shape ChatGPT reads (Agent Plugins 1.0.0 plus
// OpenAI's `com.openai` extension), the MCP server is production's, every path resolves, the skills
// name only tools and events open-bot serves, and the setup guide shows the same text the package
// ships, so what the owner pastes is what the skill says.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const ROOT = new URL("../../", import.meta.url);
const PLUGIN = "integrations/chatgpt-plugin/";
const read = (path) => readFileSync(new URL(path, ROOT), "utf8");
const json = (path) => JSON.parse(read(path));
const exists = (path) => existsSync(new URL(path, ROOT));

/** The deployment the owner connected, the same the phone and the desktop app default to. */
const PRODUCTION = "https://openbot.up.railway.app";
const GUIDE = "apps/site/src/app/docs/chatgpt/page.mdx";
const TOOLS = [
  "apps/web/src/features/chatgpt-access/server/tools/read-tools.ts",
  "apps/web/src/features/chatgpt-access/server/tools/write-tools.ts",
];
const EVENTS = "packages/domain/src/chatgpt-events/events.ts";

/** The `name: "..."` of each definition in a source file, in order. */
const definedNames = (path) =>
  [...read(path).matchAll(/^\s+name: "([a-z_]+)",$/gm)].map((m) => m[1]);
const TOOL_NAMES = TOOLS.flatMap(definedNames);
const EVENT_NAMES = definedNames(EVENTS);

/** A path inside the plugin, as the manifests write it: `./` and never leaving the folder. */
function pluginPath(path) {
  assert.match(path, /^\.\/(?!.*\.\.)/, `${path} must start with ./ and stay in the plugin`);
  return PLUGIN + path.slice(2);
}

/** A SKILL.md's frontmatter fields and its body. */
function skill(path) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(read(path));
  assert.ok(match, `${path} has no frontmatter`);
  const fields = Object.fromEntries(
    match[1].split("\n").map((line) => {
      const at = line.indexOf(": ");
      return [line.slice(0, at), line.slice(at + 2)];
    }),
  );
  return { fields, body: match[2] };
}

const SKILLS = readdirSync(new URL(`${PLUGIN}skills/`, ROOT), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

/** The custom rules a document lists: table rows whose second cell is one of the dot's choices. */
const CHOICES = [
  "Take action without asking",
  "Take action when you say so",
  "Ask before taking action",
  "Hand off to you",
];
function customRules(text) {
  return [...text.matchAll(/^\|(.+)\|(.+)\|$/gm)]
    .map((m) => [m[1].trim(), m[2].trim()])
    .filter(([, choice]) => CHOICES.includes(choice));
}

test("both manifests read the server's own names", () => {
  assert.ok(TOOL_NAMES.includes("delegate") && TOOL_NAMES.length >= 10, String(TOOL_NAMES));
  assert.ok(EVENT_NAMES.includes("run_finished") && EVENT_NAMES.length >= 5, String(EVENT_NAMES));
});

test("plugin.json is an Agent Plugins 1.0.0 manifest with ChatGPT's listing", () => {
  const manifest = json(`${PLUGIN}plugin.json`);
  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.match(manifest.name, /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
  assert.ok(manifest.name.length <= 64);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  // The schema allows these root fields and no others.
  const allowed = [
    "$schema",
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "extensions",
  ];
  assert.deepEqual(
    Object.keys(manifest).filter((key) => !allowed.includes(key)),
    [],
  );

  const openai = manifest.extensions["com.openai"];
  assert.ok(exists(pluginPath(openai.onboardingSkill)), "the onboarding skill exists");
  const listing = openai.interface;
  assert.ok(listing.displayName.length <= 30 && listing.shortDescription.length <= 30);
  assert.ok(listing.longDescription.length <= 4000);
  assert.ok(listing.defaultPrompt.length <= 3);
  for (const prompt of listing.defaultPrompt) assert.ok(prompt.length <= 128, prompt);
  assert.match(listing.brandColor, /^#[0-9A-F]{6}$/i);
  assert.match(listing.brandColorDark, /^#[0-9A-F]{6}$/i);
  for (const field of ["composerIcon", "logo"]) {
    const icon = pluginPath(listing[field]);
    // Square, at least 48 by 48, as OpenAI requires of every icon.
    const svg = read(icon);
    const box = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
    assert.ok(box && box[1] === box[2] && Number(box[1]) >= 48, `${icon} is square and >= 48`);
  }
});

test("mcp.json is production's open-bot, over Streamable HTTP with ChatGPT's CIMD client", () => {
  const config = json(`${PLUGIN}mcp.json`);
  assert.equal(config.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  assert.deepEqual(Object.keys(config), ["$schema", "mcpServers"]);
  assert.deepEqual(Object.keys(config.mcpServers), ["open-bot"]);
  const server = config.mcpServers["open-bot"];
  assert.equal(server.type, "streamable-http");
  assert.equal(server.url, `${PRODUCTION}/api/mcp`);
  // ChatGPT signs in with its client metadata document; no client id or secret is shipped.
  // The Agent Plugins schema allows only type, url and headers here, so a strict validator rejects
  // this extension; OpenAI documents it, and ChatGPT reads it. Without it ChatGPT may fall back to
  // dynamic client registration, which open-bot doesn't offer. Keep it: see the plugin's README.
  assert.deepEqual(server.extensions["com.openai"].auth, {
    type: "oauth",
    client: { mode: "cimd" },
  });
  for (const app of ["apps/mobile/src/lib/config.ts", "apps/desktop/src/env.ts"])
    assert.ok(read(app).includes(`"${PRODUCTION}"`), `${app} defaults to ${PRODUCTION}`);
  // The route the URL names is the MCP endpoint.
  assert.ok(exists("apps/web/src/app/api/mcp/route.ts"));
});

test("every skill has a name that matches its folder and a description", () => {
  assert.deepEqual(SKILLS.sort(), ["chief-of-staff", "setup"]);
  for (const name of SKILLS) {
    const { fields, body } = skill(`${PLUGIN}skills/${name}/SKILL.md`);
    assert.equal(fields.name, name);
    assert.ok(fields.description && fields.description.length <= 1024, `${name}'s description`);
    assert.ok(body.trim().length > 0);
  }
});

test("the skills and the custom instructions name only tools and events open-bot serves", () => {
  const known = new Set([...TOOL_NAMES, ...EVENT_NAMES]);
  const texts = {
    ...Object.fromEntries(
      SKILLS.map((name) => [name, skill(`${PLUGIN}skills/${name}/SKILL.md`).body]),
    ),
    "custom-instructions.txt": read(`${PLUGIN}custom-instructions.txt`),
  };
  for (const [name, text] of Object.entries(texts)) {
    const named = new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    assert.deepEqual(
      [...named].filter((word) => !known.has(word)),
      [],
      name,
    );
  }
  // The chief of staff knows every tool and every event.
  const chief = texts["chief-of-staff"];
  assert.deepEqual(
    [...known].filter((word) => !chief.includes(`\`${word}\``)),
    [],
  );
});

test("the setup guide shows the custom instructions and custom rules the package ships", () => {
  const guide = read(GUIDE);
  const instructions = read(`${PLUGIN}custom-instructions.txt`);
  // Short enough for any instructions box; the dot's has no documented limit.
  assert.ok(instructions.length <= 1500, `${instructions.length} characters`);
  // The whole text, line for line: the guide's block is what the owner copies.
  const block = /```text title="Custom instructions"\n([\s\S]*?)```/.exec(guide);
  assert.ok(block, "the guide has a text block titled Custom instructions");
  assert.deepEqual(block[1].split("\n"), instructions.split("\n"));
  // The skills say it in their own words and don't quote it, so there is no third copy to keep.

  const rules = customRules(read(`${PLUGIN}skills/setup/SKILL.md`));
  assert.equal(rules.length, 4);
  assert.deepEqual(customRules(guide), rules);
});

test("the local marketplace lists the plugin", () => {
  const marketplace = json("integrations/.agents/plugins/marketplace.json");
  const [entry] = marketplace.plugins;
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(entry.name, json(`${PLUGIN}plugin.json`).name);
  assert.equal(`integrations/${entry.source.path.slice(2)}/`, PLUGIN);
  assert.ok(entry.policy.installation && entry.policy.authentication && entry.category);
});
