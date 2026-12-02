import notifee, { AuthorizationStatus } from "@notifee/react-native";
import { useFocusEffect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import NativeEgress, { type EgressNativeStatus } from "../../../modules/egress";
import { api } from "@/lib/api";
import { queryKeys } from "@/lib/query";
import { ensureChannels } from "@/push/notifications";
import {
  latestReads,
  readNotificationAccess,
  type NotificationAccess,
  type NotificationReads,
} from "@/features/settings/notification-settings";

/**
 * Where the computer's browser traffic goes now. The "computer" event refreshes it; while a screen
 * shows the counters, `live` also polls, since the relay doesn't announce every byte.
 */
export const useEgressStatus = (live = false) =>
  useQuery({
    queryKey: queryKeys.egress,
    queryFn: () => api.egress.status(),
    refetchInterval: live ? 10_000 : false,
  });

/**
 * Paired phones, with when the request started: a list says nothing about a pairing made after
 * its request began (see `removedOnServer`).
 */
export const useEgressDevices = () =>
  useQuery({
    queryKey: queryKeys.egressDevices,
    queryFn: async () => {
      const startedAt = Date.now();
      return { list: await api.egress.devices(), startedAt };
    },
  });

export interface NativeEgressState {
  status: EgressNativeStatus;
  notifications: { permission: boolean; connection: boolean };
  battery: { exempt: boolean; miui: boolean };
  standby: { enabled: boolean; exempt: boolean };
}

function readNative(): NativeEgressState {
  const allowed = NativeEgress.notificationsAllowed();
  return {
    status: NativeEgress.status(),
    notifications: { permission: allowed.permission, connection: allowed.connection },
    battery: NativeEgress.batteryOptimization(),
    standby: NativeEgress.lowPowerStandby(),
  };
}

/**
 * This phone's side: the service and its counters as they change, and what Android allows. The
 * owner fixes permissions in Android's settings, so they're read again whenever the app or the
 * screen comes back.
 */
export function useNativeEgress(): NativeEgressState & { refresh: () => void } {
  const [state, setState] = useState(readNative);
  const refresh = useCallback(() => setState(readNative()), []);
  useEffect(() => {
    const subscription = NativeEgress.addListener("status", (status) =>
      setState((current) => ({ ...current, status })),
    );
    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => {
      subscription.remove();
      appState.remove();
    };
  }, [refresh]);
  useFocusEffect(refresh);
  return { ...state, refresh };
}

const NOTIFICATION_READS: NotificationReads = {
  ensureChannels,
  permitted: async () =>
    (await notifee.getNotificationSettings()).authorizationStatus ===
    AuthorizationStatus.AUTHORIZED,
  channels: () => notifee.getChannels(),
};

/** Whether Android lets the app notify now, read fresh. */
export const notificationsPermitted = NOTIFICATION_READS.permitted;

/**
 * Whether Android lets the app notify, and which of its channels are off; null until read. The
 * owner changes these in Android's settings, so they're read again whenever the app or the screen
 * comes back. Only the latest read counts, and one that fails keeps what was read before.
 * `refresh` reads again, for a change the app made itself, like the permission prompt.
 */
export function useNotificationAccess(): {
  access: NotificationAccess | null;
  refresh: () => void;
} {
  const [access, setAccess] = useState<NotificationAccess | null>(null);
  const [reads] = useState(latestReads);
  const refresh = useCallback(() => {
    const read = reads.start();
    void readNotificationAccess(NOTIFICATION_READS)
      .then((next) => {
        if (reads.isLatest(read)) setAccess(next);
      })
      .catch((error: unknown) => console.warn("couldn't read notification settings", error));
  }, [reads]);
  useEffect(() => {
    const appState = AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    return () => {
      // A read still running when the screen goes doesn't set anything.
      reads.stop();
      appState.remove();
    };
  }, [reads, refresh]);
  useFocusEffect(refresh);
  return { access, refresh };
}
