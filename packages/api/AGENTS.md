# packages/api

The oRPC contracts: the API the web app serves to its browser pages and the Android app, the worker's internal API the web app calls, and botd's API the worker calls.
It holds shapes only, with no handlers.
Handlers and the queries behind them go in the web app's features (`apps/web/src/features/<feature>/server/`), mounted in `apps/web/src/lib/server/api/router.ts`.
Shared domain logic goes in `packages/domain`.

## Entry points

- `@open-bot/api` is `packages/api/src/index.ts`: the app's contract, views, client and event refresh map.
- `@open-bot/api/worker` is `packages/api/src/worker/index.ts`: `workerContract`, the worker's views and `createWorkerClient`. The phone never imports it.
  `packages/api/src/worker/contract.ts` composes its namespaces from `packages/api/src/worker/contracts/<feature>.ts`; `packages/api/src/worker/base.ts` has `WorkerMeta` and the `base` and `computer` builders.
- `@open-bot/api/botd` is `packages/api/src/botd/index.ts`: `botdContract`, `BOTD_SOCKETS` and `createBotdClient`. botd implements it in `apps/botd/src/router.ts`; only the worker calls it.
- `@open-bot/api/desktop` is `packages/api/src/desktop.ts`: what the desktop app gets from `/api/desktop/egress-token`. It imports only zod, so the Electron bundle stays small.
- `packages/api/src/contract.ts` composes the app's oRPC namespaces from `packages/api/src/contracts/<feature>.ts`, where procedures and their shared input schemas live; it re-exports the public inputs and constants. `packages/api/src/base.ts` has its error map and shared input pieces.
- `packages/api/src/views.ts` has the view schemas (`teammateSummarySchema`, `chatDataSchema`, ...); feature files (`home.ts`, `automations.ts`, `teammates.ts`, `integrations.ts`, `settings.ts`, `skills.ts`, `tasks.ts`, `vault.ts`, `memory.ts`) have the rest.
- `packages/api/src/events.ts` has `APP_EVENT_REFRESHES`: which procedures each app event refreshes.
  The web app applies it in `apps/web/src/lib/client/refresh.ts`.
- `packages/api/src/client.ts` has `createApiClient`, a typed client for `<appUrl>/api/rpc`.
- `packages/api/src/live.ts` has the server-sent event parser and the chat stream types.
- `packages/api/src/uploads.ts` is the client side of `PUT /api/uploads/<id>`: headers, answers and `uploadWithRetries`, shared by the web app and the phone.
- `packages/api/src/screens.ts` and `packages/api/src/egress.ts` have the screen and egress views.
- `packages/api/src/version.ts` has `MOBILE_API_VERSION`, the one number an Android build and the server must agree on, its header and refusal status, and `mobileApiMismatchWords()`, the only place that words a mismatch.

## Invariants

- Everything exported must be serializable and safe for React Native, with no Node imports.
- The only dependencies are `@open-bot/domain`, zod and oRPC.
- Adding a procedure needs a handler: in the web feature's `server/routes.ts` for the app's contract, in `apps/worker/src/rpc/router.ts` for `workerContract`, or in `apps/botd/src/router.ts` for `botdContract`.
- `workerContract` and `botdContract` have fixed REST paths.
  The web app, the worker and the computer deploy from one commit, so a path or a field changes on both sides in the same change, with nothing kept for an older caller.
- Schemas for botd's wire shapes (health, leases, events, action results) live in `packages/domain/src/computer/protocol.ts`; the contract composes them.
- The worker bundler resolves this package for its types, so new deps must be declared (`apps/worker/build.mjs`).
- The stream format in `live.ts` is a public contract with the phone: do not change event names without shipping both sides.
- A change that would break an Android build made before it bumps `MOBILE_API_VERSION` by one in the same PR; the header comment in `packages/api/src/version.ts` lists what counts.
  The server refuses every other number, older or newer, so never add a per-field fallback for an older phone build.

## Tests

- `pnpm --filter @open-bot/api test` runs `packages/api/src/live.test.ts`, `packages/api/src/uploads.test.ts`, `packages/api/src/version.test.ts` and any other unit tests.
- Feature-local `apps/web/src/features/*/server/routes.integration.test.ts` suites call every read through the web router on a throwaway database, so a view that disagrees with its query fails there.
- `pnpm --filter @open-bot/api typecheck` checks types.
- `e2e/api.spec.ts` drives the contract through the real stack.
- `apps/worker/src/rpc/handler.test.ts` and `apps/worker/src/rpc/router.integration.test.ts` drive `workerContract` through the worker's HTTP server.
- `apps/botd/src/contract.test.ts` drives `botdContract` through botd's server, and `apps/worker/src/computer/client.test.ts` drives the worker's client against a stand-in botd.

## Docs

- `apps/site/src/app/docs/reference/http-api/page.mdx`
- `apps/site/src/app/docs/architecture/web-app/page.mdx`
- The files a new procedure touches are in "Add a web screen" (`apps/web/AGENTS.md`) and "Add a mobile screen" (`apps/mobile/AGENTS.md`).
