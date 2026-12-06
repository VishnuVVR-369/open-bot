"use client";

import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import type { BetterAuthClientPlugin } from "better-auth/client";
import { createAuthClient } from "better-auth/react";
import type { passkeyReset } from "./server/passkey-reset";

/** Types the passkey-reset endpoints: `authClient.passkeyReset.status()` and `.setPassword()`. */
const passkeyResetClient = () =>
  ({
    id: "passkey-reset",
    $InferServerPlugin: {} as ReturnType<typeof passkeyReset>,
  }) satisfies BetterAuthClientPlugin;

/**
 * `oauthProviderClient()` carries an OAuth request through sign-in and consent: on a page opened
 * by the OAuth flow (its query is signed), it adds that query to the sign-in and consent requests,
 * and the server answers with where to go next, which the client follows.
 */
export const authClient = createAuthClient({
  plugins: [passkeyClient(), passkeyResetClient(), oauthProviderClient()],
});
