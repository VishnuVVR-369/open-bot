# open-bot plugin for ChatGPT

The ChatGPT plugin package for open-bot, in the Agent Plugins 1.0.0 format.
It makes ChatGPT, and the owner's dot, a chief of staff: it hands work to open-bot's teammates, follows it, and relays their questions and approvals.
The teammates do the work.

The setup guide is the docs page "Use it from ChatGPT" (`apps/site/src/app/docs/chatgpt/page.mdx`), and how the pieces fit is "ChatGPT integration" (`apps/site/src/app/docs/architecture/chatgpt/page.mdx`).

## Layout

| Path                                  | What it is                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `plugin.json`                         | The manifest: identity, and ChatGPT's listing and onboarding skill under `extensions.com.openai`                   |
| `mcp.json`                            | open-bot's MCP server: `https://openbot.up.railway.app/api/mcp`, Streamable HTTP, OAuth with ChatGPT's CIMD client |
| `skills/chief-of-staff/SKILL.md`      | How ChatGPT routes work, briefs, follows up, relays approvals and reports                                          |
| `skills/setup/SKILL.md`               | The onboarding skill: checks the connection, suggests custom rules, offers alerts                                  |
| `custom-instructions.txt`             | The short version of the skill, to paste into the dot's custom instructions                                        |
| `assets/icon.svg`                     | The icon and composer icon                                                                                         |
| `../.agents/plugins/marketplace.json` | A local marketplace with this plugin, for the ChatGPT desktop app and Codex                                        |

The MCP URL is the owner's production deployment.
A different deployment changes `url` in `mcp.json` to its own `/api/mcp`.

### Why `mcp.json` doesn't validate against its `$schema`

`mcp.json` names the Agent Plugins 1.0.0 schema, whose Streamable HTTP server allows only `type`, `url` and `headers`.
OpenAI documents its OAuth settings as `extensions["com.openai"].auth` on that same server, which the schema rejects as an extra property.
The file follows OpenAI, because ChatGPT is the one that reads it: without `auth.client.mode: "cimd"`, ChatGPT may try dynamic client registration (DCR), which open-bot doesn't offer, and the sign-in fails.
Don't remove the extension to make a validator pass; `scripts/check/chatgpt-plugin.test.mjs` requires it.
If ChatGPT still can't register, the setup guide's troubleshooting table says what to do.

## Install

On a plan that can upload plugins, zip this folder and upload it in ChatGPT's Plugins.

```sh
cd integrations && zip -r open-bot-plugin.zip chatgpt-plugin
```

In the ChatGPT desktop app or Codex, add the local marketplace instead:

```sh
codex plugin marketplace add ./integrations
```

Where neither is available, connect open-bot as a custom MCP server and paste `custom-instructions.txt` into the dot's custom instructions; the docs page walks through it.

## Checks

`pnpm test:scripts` runs `scripts/check/chatgpt-plugin.test.mjs`.
It checks that the manifests have the shape ChatGPT reads, that `mcp.json` points at the production MCP endpoint, that every path and skill resolves, that the skills and `custom-instructions.txt` name only tools and events open-bot serves, and that the docs page shows the same custom instructions and custom rules as this folder.
