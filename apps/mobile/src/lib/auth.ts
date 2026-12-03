import { expoClient } from "@better-auth/expo/client";
import { mobileApiHeaders } from "@open-bot/api";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { APP_URL, SCHEME } from "./config";
import { checked } from "./version-check";

/**
 * Your open-bot session. Better Auth keeps its cookie in SecureStore (backed by the Android
 * Keystore) and sends it with its own requests; `requestHeaders` gives it to everything else.
 * Its requests say the number this build was made with and pass the same check as the rest.
 */
export const authClient = createAuthClient({
  baseURL: APP_URL,
  fetchOptions: {
    headers: mobileApiHeaders(),
    customFetchImpl: checked((input: string | URL | Request, init?: RequestInit) =>
      fetch(input instanceof URL ? input.href : input, init),
    ),
  },
  plugins: [expoClient({ scheme: SCHEME, storagePrefix: "openbot", storage: SecureStore })],
});

/**
 * The headers of every request the app makes to open-bot outside Better Auth, the one place they
 * are made: the session cookie, which makes it yours, and the number this build was made with
 * (`MOBILE_API_VERSION`), which the server checks before anything else.
 */
export async function requestHeaders(): Promise<Record<string, string>> {
  const cookie = await authClient.getCookie();
  return { ...mobileApiHeaders(), ...(cookie ? { cookie } : {}) };
}
