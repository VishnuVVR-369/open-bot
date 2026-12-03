import { mobileApiHeaders, type MobileApiMismatch } from "@open-bot/api";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { APP_URL } from "./config";
import {
  checkVersionAgain,
  subscribeVersionMismatch,
  versionMismatch,
  type CheckOutcome,
} from "./version-check";

/** The server's refusal of this build, or null while it takes it. */
export function useVersionMismatch(): MobileApiMismatch | null {
  return useSyncExternalStore(subscribeVersionMismatch, versionMismatch);
}

/** Ask the server once whether it takes this build now. */
export function askServerAgain(): Promise<CheckOutcome> {
  return checkVersionAgain(() =>
    fetch(`${APP_URL}/api/mobile/version`, {
      headers: mobileApiHeaders(),
      credentials: "omit",
      cache: "no-store",
    }),
  );
}

/**
 * While the server refuses this build, ask again each time you come back to the app, and at no
 * other time: a deploy may have finished meanwhile. Mounted once, in the root layout.
 */
export function useCheckVersionOnReturn(mismatched: boolean): void {
  useEffect(() => {
    if (!mismatched) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void askServerAgain();
    });
    return () => subscription.remove();
  }, [mismatched]);
}
