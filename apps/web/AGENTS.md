<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# apps/web

The Next.js app the owner uses: pages and components, the oRPC API that the browser and the mobile app read and write through, the SSE stream and file routes.
It does not run teammates or touch the computer; that is the worker (`apps/worker`) and botd (`apps/botd`), reached through the typed client in `apps/web/src/lib/server/worker.ts` (`workerContract`).
Shared types and the mobile contract belong in `packages/domain` and `packages/api`.

## Entry points

- `apps/web/src/app` is the App Router tree: `(app)` pages, `(auth)` sign-in, and `api/*` routes.
- `apps/web/src/features/<feature>/` is one folder per feature: its views in `components/`, its hooks in `hooks.ts`, and its server side (reads in `server/queries.ts`, or a `server/service.ts` when it also changes things, and API procedures in `server/routes.ts`).
  Code outside the folder imports only its `index.ts` (client side) or `server.ts` (server side); `apps/web/src/features/boundaries.test.ts` checks it.
  Nothing `index.ts` reaches may import server code (`server-only`, `@open-bot/db`, a package's `/server` entry), since a client component that imports it puts it in the browser; the same test checks that too.
- Feature ownership follows the UI: `app-shell` owns app state, attention and shared shell hooks; `notifications` owns the notification popover, reads and mark-read; `settings` owns profile and browsing/egress (including paired-device authentication).
  `teammates` and `chat` own their lists, `chat` owns attachment uploads, and `files` owns folder uploads.
- `apps/web/src/lib/server/` keeps cross-cutting infrastructure: auth, session, DB, env, realtime, publishing, the worker client and the worker's status read.
  `apps/web/src/lib/server/api/` contains only the RPC builder, error type and router composition; feature services live beside their routes.
- `apps/web/src/app/api/stream/route.ts` is the SSE stream, fed by `apps/web/src/lib/server/realtime.ts`.
- `apps/web/src/app/api/rpc/[[...rest]]` serves the oRPC router in `apps/web/src/lib/server/api/router.ts` for the browser and mobile; features build their procedures with `os` from `apps/web/src/lib/server/api/rpc.ts`, which checks the session and maps errors.
- `apps/web/src/lib/client/rpc.ts` is the browser's typed client (`api`) and its TanStack Query helpers (`orpc`); `apps/web/src/lib/client/errors.ts` tells offline, signed-out and not-found failures apart.
- `apps/web/src/lib/client/mutate.ts` has `attempt()` for writes, and uploads live in `apps/web/src/features/chat/uploads.ts` (attachments) and `apps/web/src/features/files/uploads.ts` (folders).
- `apps/web/src/proxy.ts` and `apps/web/src/instrumentation.ts` run at the edge of requests and at boot.
- `apps/web/next.config.ts` lists `transpilePackages`.

## Invariants

- Every non-test file in `apps/web/src/lib/server/`, and in a feature's `server.ts` and `server/`, imports `server-only`.
- Files with `"use client"` must not import from `lib/server` or a feature's server side.
- Browser reads go through the API with TanStack Query: a hook in the feature's `hooks.ts` built from `orpc` (`apps/web/src/lib/client/rpc.ts`).
- Query keys are procedure paths (`orpc.tasks.key()`); never write a key by hand.
  App events refresh queries by `APP_EVENT_REFRESHES` in `packages/api/src/events.ts`.
- Routes in `apps/web/src/app/api/*/route.ts` are only for streams, bytes (downloads, uploads, thumbnails), tokens and outside callers (webhooks, OAuth); a JSON read is a procedure.
- Server components read through a feature's `server.ts`, never `db` directly; shared infrastructure stays in `apps/web/src/lib/server`.
- Browser writes go through the API too: `attempt(api.chats.archive({ chatId }))` (`apps/web/src/lib/client/mutate.ts`) returns `{ ok, data }` or `{ ok, error }`.
  A new write is a procedure in `packages/api/src/contract.ts` with its handler in the feature's `server/routes.ts`, never a server action: those run one at a time per client and the phone can't call them.
  `apps/web/src/no-server-actions.test.ts` fails on any `"use server"`.
- A service throws `ApiError` (`apps/web/src/lib/server/api/errors.ts`) for a refusal you see, with a code the router turns into the API's error and status.
- Route handlers are wrapped in `authed()` (`apps/web/src/lib/server/route.ts`), which also refuses writes from other sites.
  A route that takes writes without `authed()` must be listed, with why, in `apps/web/src/app/api/routes.test.ts`.
- `authed()` and the API handler refuse an Android build made for another `MOBILE_API_VERSION` with a 426, before the session is read (`mobileVersionRefusal()` in `apps/web/src/lib/server/mobile-version.ts`); the browser, which sends an `Origin` on every write and never says the number, is not affected.
  A route the phone calls without `authed()` calls it itself, as `apps/web/src/app/api/stream/route.ts` and `apps/web/src/app/api/auth/[...all]/route.ts` do.
  `apps/web/src/app/api/routes.test.ts` fails for a route that makes the check neither way, unless it is listed there with why (a browser-only callback, or a caller with its own credential).
- Every oRPC procedure is built with `os` from `apps/web/src/lib/server/api/rpc.ts`, so it goes through the session middleware there.
- `apps/web/src/components/ui` is shadcn output (`apps/web/components.json`); do not edit it by hand, and eslint ignores it.
- A new workspace dependency must be added to `transpilePackages` in `apps/web/next.config.ts`.
- `apps/web/tsconfig.json` extends `tsconfig.base.json`, so the app is type-checked as strictly as the packages, and Next.js never edits it.
  A new folder with generated types (a new `distDir`) must be added to its `include` by hand, or its route types go unchecked.

## Recipes

Paths are relative to the repo root; symbols are in parentheses.

### Add a web screen

1. `apps/web/src/app/(app)/<route>/page.tsx` (thin, wraps `<Page>`), importing its view from the feature's `index.ts`.
   A feature is a folder in `apps/web/src/features/<feature>/` (`apps/web/src/features/tasks` is the example): `"use client"` views in `components/`, hooks in `hooks.ts`, and the server side in `server/`, reached through `server.ts`.
   Put reads and services with the UI that owns them; reuse a feature through its public entries instead of creating a shared query or service bucket.
2. A procedure in `packages/api/src/contracts/<feature>.ts` (composed in `packages/api/src/contract.ts`) with its view schema; its read in the feature's `server/queries.ts` and its handlers in `server/routes.ts` (built with `os` from `apps/web/src/lib/server/api/rpc.ts`), mounted in `apps/web/src/lib/server/api/router.ts`; and a hook in the feature's `hooks.ts` (`orpc.<path>.queryOptions()`).
   Say which app events refresh it in `APP_EVENT_REFRESHES` (`packages/api/src/events.ts`).
3. Nav: `apps/web/src/components/app/sidebar.tsx` and `apps/web/src/components/app/command-menu.tsx`.

## Tests

- Unit: `pnpm --filter @open-bot/web test` (vitest, skips integration suites), including the cross-site checks in `apps/web/src/app/api/routes.test.ts` and `apps/web/src/app/api/rpc/[[...rest]]/route.test.ts`.
- Types: `pnpm --filter @open-bot/web typecheck`.
- Integration: `pnpm test:integration` discovers feature-local `server/*.integration.test.ts` suites against throwaway Postgres.
  API suites use `apps/web/src/test/api/harness.ts` and `apps/web/src/test/api/seed.ts`: real router, middleware, queries and output validation, a seeded database and a worker stand-in per suite.
  Keep cross-feature composition assertions in `apps/web/src/features/app-shell/server/routes.integration.test.ts`; keep a feature's own cases next to its routes.
  `apps/web/src/features/settings/server/egress-device.integration.test.ts` covers paired-device credentials.
- End to end: `pnpm e2e` runs the Playwright specs in `e2e/` against a local stack, for example `e2e/pocket-inbox.spec.ts` and `e2e/api.spec.ts`.
- Built artifact: `pnpm --filter @open-bot/web build` when you touch bundling, `next.config.ts` or dependencies.
- UI changes also follow the openbot-ui-review skill.

## Docs

- `apps/site/src/app/docs/architecture/web-app/page.mdx`
- `apps/site/src/app/docs/architecture/data/page.mdx`
- `apps/site/src/app/docs/security/page.mdx`
