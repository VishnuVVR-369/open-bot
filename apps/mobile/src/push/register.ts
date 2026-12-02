import notifee, { EventType, type Notification } from "@notifee/react-native";
import * as Device from "expo-device";
import * as Network from "expo-network";
import { router, type Href } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { api } from "@/lib/api";
import { signOutsSettled } from "@/lib/phone-egress";
import { keysForPush, queryClient, queryKeys } from "@/lib/query";
import { visibleChat } from "@/lib/realtime";
import RunProgress from "../../modules/run-progress";
import { subscribeVersionMismatch, versionMismatch } from "../lib/version-check";
import { messaging } from "./firebase";
import { ensureChannels, handleNotificationEvent, handlePushData } from "./notifications";
import { parsePushData } from "./payload";
import { PushRegistrar } from "./registrar";

/**
 * The notification that opened the app stays the "initial" one for as long as the app runs, so
 * remember it was handled: signing out and in again mustn't open it a second time.
 */
const openedInitial = new Set<string>();

/** A notification button that opens the app at the notification's screen, instead of acting. */
const OPENS_APP = ["review", "take-over", "type-code"];

/** Where a press on `notification` (its body, or the button `action`) goes, and its key in `openedInitial`. */
function pressTarget(notification: Notification | undefined, action: unknown) {
  const raw = notification?.data?.url;
  const url =
    action === "type-code" && typeof raw === "string" && raw.startsWith("/screens/")
      ? `${raw}${raw.includes("?") ? "&" : "?"}code=1`
      : raw;
  return { url, key: notification?.id ? JSON.stringify([notification.id, url]) : null };
}

function open(url: unknown) {
  if (typeof url === "string" && url.startsWith("/")) router.push(url as Href);
}

/**
 * Whether the update screen is in front, as the root layout last rendered it. The version check
 * changes a moment before the navigator has the app's screens back, and a screen opened in
 * between is dropped, so what a press may open goes by both.
 */
let updateScreenInFront = false;

/** Whether a notification may open its screen now: not while the update screen must stay in front. */
const mayOpen = () => !updateScreenInFront && versionMismatch() === null;

/**
 * A notification pressed while the app is in front opens its screen. Not while the server refuses
 * this build: the update screen stays in front, and the press isn't remembered as handled, so
 * `openInitialNotification` opens it once the two match.
 */
function openPressed(notification: Notification | undefined, action: unknown) {
  if (!mayOpen()) return;
  const { url, key } = pressTarget(notification, action);
  if (key) openedInitial.add(key);
  open(url);
}

/** Opens the screen of the notification that brought the app to the front, once. */
async function openInitialNotification() {
  // Not asked for while refused, so nothing can use it up before it may open.
  if (!mayOpen()) return;
  const initial = await notifee.getInitialNotification();
  // The server may have refused this build while Android answered.
  if (!initial || !mayOpen()) return;
  const { url, key } = pressTarget(initial.notification, initial.pressAction?.id);
  if (!key || openedInitial.has(key)) return;
  openedInitial.add(key);
  open(url);
}

/** Registers the token with this sign-in's registration. */
async function register(token: string, registration: string): Promise<void> {
  await api.push.registerDevice({
    token,
    platform: "android",
    device: Device.modelName ?? "Android phone",
    registration,
  });
}

/**
 * While you're signed in (`sessionId`, your session's id; null when signed out): notification
 * channels and permission, this phone's FCM token on the server with this sign-in's registration,
 * pushes that arrive while the app is open, and taps that open the right screen.
 *
 * The token is registered when you sign in or the app starts, and checked again whenever the app
 * comes back to the screen or back online, or Firebase gives it a new one (`PushRegistrar`): a
 * registration that failed is tried again with backoff, and stops when you sign out.
 *
 * Mounted for the whole sign-in, also while the server refuses this build (`lib/version-check.ts`)
 * and the update screen is in front (`updateScreen`, as the root layout renders it). The
 * listeners stay: without them a reply typed into a notification, or an Approve, pressed while
 * the app is in front would reach nobody and be lost, and a push would never show. Their handlers
 * fail safe by themselves, since the calls they make never leave the phone. What must wait for
 * the two to match is held back here, and catches up without a restart: the token is registered
 * the moment they match, and a notification pressed meanwhile opens its screen once the app's
 * screens are back.
 */
export function usePushNotifications(sessionId: string | null, updateScreen: boolean) {
  // Before the listeners' effect, so they never see the screen of the render before.
  useEffect(() => {
    const was = updateScreenInFront;
    updateScreenInFront = updateScreen;
    // The app's screens are rendered again: what was pressed while they weren't opens now.
    if (sessionId && was && !updateScreen) void openInitialNotification();
  }, [sessionId, updateScreen]);
  useEffect(() => {
    if (!sessionId) return;
    const cleanups: (() => void)[] = [];
    let registrar: PushRegistrar | null = null;
    /** This sign-in's registration, once the sign-out before it has settled. */
    let registration: string | null = null;
    let ended = false;
    // First: after sign-out nothing registers this sign-in again, and a reply that comes later
    // changes nothing.
    cleanups.push(() => {
      ended = true;
      registrar?.stop();
    });
    const fcm = messaging();
    /**
     * Keeps the token registered while the server takes this build. One registrar per stretch of
     * that: a refusal stops it for good (a try on its way, or waiting, changes nothing), and the
     * next one registers the token the phone has by then.
     */
    const keepRegistered = () => {
      if (ended || registrar || registration === null || !fcm || versionMismatch()) return;
      registrar = new PushRegistrar({
        registration,
        token: () => fcm.getToken(fcm.getMessaging()),
        register,
        onError: (error) => console.warn("couldn't register for notifications", error),
      });
      registrar.sync();
    };
    // A sign-out still tearing down the sign-in before (its session ended, and you signed in
    // again at once) finishes first: it forgets the registration and deletes the token.
    void signOutsSettled().then(() => {
      if (ended) return;
      // This sign-in, which every push to this phone carries: one per session, so a new sign-in
      // never uses the registration of one before it, even one this phone never saw end. Taken
      // before the token is registered, so no push can carry it before the phone has it.
      registration = RunProgress.registration(sessionId);
      keepRegistered();
    });
    // The listener runs before the refused request's caller hears of it, so a registration the
    // server refused is not taken for a failure to try again.
    cleanups.push(
      subscribeVersionMismatch(() => {
        if (versionMismatch()) {
          registrar?.stop();
          registrar = null;
        } else keepRegistered();
      }),
    );
    // A run's progress notification goes while its chat is on screen, where the run shows anyway.
    RunProgress.setVisibleChat(visibleChat.get());
    cleanups.push(visibleChat.subscribe((chatId) => RunProgress.setVisibleChat(chatId)));
    void (async () => {
      await ensureChannels();
      await notifee.requestPermission();
      await openInitialNotification();
    })();

    // A Review/body press can launch an already mounted app. Its background event does not
    // reach onForegroundEvent, so consume the Android launch intent on resume as well.
    // Back on screen, the token is checked too: it may have changed while the app wasn't running.
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void openInitialNotification();
      registrar?.sync();
    });
    cleanups.push(() => appState.remove());
    // Back online: a registration that failed offline goes now, with a fresh set of tries. The
    // listener reports only changes, so an app started offline learns that from the state now,
    // unless a change came first.
    let online: boolean | null = null;
    const reachable = ({ isConnected, isInternetReachable }: Network.NetworkState) =>
      isConnected !== false && isInternetReachable !== false;
    const network = Network.addNetworkStateListener((state) => {
      const now = reachable(state);
      if (now && online === false) registrar?.sync();
      online = now;
    });
    cleanups.push(() => network.remove());
    void Network.getNetworkStateAsync()
      .then((state) => {
        if (online === null) online = reachable(state);
      })
      .catch(() => {});

    cleanups.push(
      notifee.onForegroundEvent(async (event) => {
        const { notification, pressAction } = event.detail;
        if (event.type === EventType.PRESS) openPressed(notification, pressAction?.id);
        if (event.type === EventType.ACTION_PRESS) {
          if (OPENS_APP.includes(pressAction?.id ?? "")) openPressed(notification, pressAction?.id);
          // Approve, Deny and Reply act here. On a build the server refuses they decide and send
          // nothing, and the notification says so, keeping what you typed.
          else await handleNotificationEvent(event);
          void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
          void queryClient.invalidateQueries({ queryKey: queryKeys.home });
        }
      }),
    );

    if (fcm) {
      const instance = fcm.getMessaging();
      cleanups.push(fcm.onTokenRefresh(instance, () => registrar?.sync()));
      cleanups.push(
        fcm.onMessage(instance, async (message) => {
          const data = parsePushData(message.data);
          if (!data) return;
          // A push about something means it changed: refresh what shows it.
          for (const queryKey of keysForPush(data))
            void queryClient.invalidateQueries({ queryKey });
          await handlePushData(data);
        }),
      );
    }
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [sessionId]);
}

/** This phone's FCM token, for waking its phone connection; null without Firebase. */
export async function currentPushToken(): Promise<string | null> {
  const fcm = messaging();
  if (!fcm) return null;
  return fcm.getToken(fcm.getMessaging()).catch(() => null);
}

/** Whether this phone holds a sign-in: it registered for pushes, and hasn't signed out since. */
export function holdsSignIn(): boolean {
  return RunProgress.signedIn();
}

/**
 * The first step of a sign-out: every progress notification goes, with the registration their
 * pushes must carry, so nothing for the account you left draws again, even a push on its way.
 */
export function forgetRunProgress(): void {
  RunProgress.reset();
}

/**
 * On sign-out: run progress goes first (`forgetRunProgress`). Then notifications to this phone
 * stop, on the server and in Firebase, and the ones it shows are removed. A session that already
 * ended can't ask the server, which is best effort: the worker sends nothing to a phone whose
 * session has expired or ended (`FcmService.deliver`).
 */
export async function unregisterPushNotifications(): Promise<void> {
  forgetRunProgress();
  const fcm = messaging();
  if (fcm) {
    const instance = fcm.getMessaging();
    const token = await fcm.getToken(instance).catch(() => null);
    if (token) await api.push.unregisterDevice({ token }).catch(() => {});
    await fcm.deleteToken(instance).catch(() => {});
  }
  await notifee.cancelAllNotifications().catch(() => {});
}
