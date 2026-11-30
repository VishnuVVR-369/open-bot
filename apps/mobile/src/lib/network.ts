import * as Network from "expo-network";
import { useEffect, useRef } from "react";
import { reachable } from "./reachable";

/** Whether the phone is online. Unknown counts as online, so nothing is blocked by mistake. */
export function useOnline(): boolean {
  return reachable(Network.useNetworkState());
}

/**
 * Whether the phone is online right now, read fresh: for a write you confirmed in a dialog, since
 * the connection may have dropped while it was open. A failed read counts as online.
 */
export async function onlineNow(): Promise<boolean> {
  try {
    return reachable(await Network.getNetworkStateAsync());
  } catch {
    return true;
  }
}

/** Calls `listener` with whether the phone is online each time its connection changes. */
export function subscribeOnline(listener: (online: boolean) => void): () => void {
  const subscription = Network.addNetworkStateListener((state) => listener(reachable(state)));
  return () => subscription.remove();
}

/**
 * Calls `callback` each time the phone comes back online after being offline: to load again
 * what couldn't load while it was away.
 */
export function useOnReconnect(callback: () => void): void {
  const online = useOnline();
  const latest = useRef(callback);
  const wasOffline = useRef(false);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    latest.current();
  }, [online]);
}
