import type { ApprovalDecision } from "@open-bot/domain";
import notifee, {
  AndroidImportance,
  AndroidCategory,
  AndroidStyle,
  EventType,
  type Event,
  type Notification,
} from "@notifee/react-native";
import { isDefinedError, safe } from "@orpc/client";
import * as Crypto from "expo-crypto";
import { AppState } from "react-native";
import { api } from "@/lib/api";
import {
  enqueueMessage,
  getOutbox,
  outboxLoaded,
  outboxSaved,
  outboxSenderActive,
} from "@/lib/outbox";
import { visibleChat } from "@/lib/realtime";
import { palette } from "@/theme/colors";
import RunProgress from "../../modules/run-progress";
import { isVersionMismatch } from "../lib/version-check";
import {
  CHANNELS,
  isOnScreen,
  outcomeText,
  planNotification,
  isUnsentReplyId,
  replyChatUrl,
  replyQueuedText,
  replyText,
  resultRunId,
  runProgressData,
  unsentReplyId,
  type ActionId,
  type DecideOutcome,
  type PushData,
} from "./payload";

const IMPORTANCE = {
  high: AndroidImportance.HIGH,
  default: AndroidImportance.DEFAULT,
  low: AndroidImportance.LOW,
} as const;

/** Notification channels, which you can tune in Android's settings. Safe to call again. */
export async function ensureChannels(): Promise<void> {
  await notifee.createChannels(
    CHANNELS.map((channel) => ({
      id: channel.id,
      name: channel.name,
      importance: IMPORTANCE[channel.importance],
      ...(channel.importance === "low" ? { vibration: false, sound: undefined } : {}),
      ...(channel.badge === false ? { badge: false } : {}),
    })),
  );
}

/** Show (or remove) what a data message from the worker describes. */
export async function handlePushData(data: PushData): Promise<void> {
  // Unsent replies' notifications are the phone's own: no push replaces or removes one.
  if (isUnsentReplyId(data.tag)) return;
  if (data.type === "dismiss") {
    await notifee.cancelNotification(data.tag);
    return;
  }
  // Drawn natively. FCM hands these to the native module directly; this path is for pushes the app
  // gets itself, like the development build's test pushes.
  const progress = runProgressData(data);
  if (progress) {
    RunProgress.handle(progress);
    return;
  }
  // The run's result replaces its progress notification, even while you're looking at its chat.
  const finished = resultRunId(data);
  if (finished) RunProgress.endRun(finished);
  const plan = planNotification(data);
  if (!plan) return;
  if (isOnScreen(data, visibleChat.get(), AppState.currentState === "active")) return;
  // A push can arrive late: don't ask about an approval that was already decided.
  if (plan.approvalId) {
    const current = await safe(api.approvals.get({ approvalId: plan.approvalId }));
    if (current.data && current.data.status !== "pending") return;
  }
  await ensureChannels();
  await notifee.displayNotification({
    id: plan.id,
    title: plan.title,
    body: plan.body,
    data: {
      url: plan.url,
      ...(data.takeoverId ? { takeoverId: data.takeoverId } : {}),
      ...(data.teammateId ? { screenId: data.teammateId } : {}),
      ...(data.chatId ? { chatId: data.chatId } : {}),
      ...(plan.approvalId ? { approvalId: plan.approvalId } : {}),
      ...(plan.reply ? { replyChatId: plan.reply.chatId } : {}),
      ...(plan.reply ? { replyTeammateId: plan.reply.teammateId } : {}),
    },
    android: {
      channelId: plan.channel,
      // Its own group per channel: bundled with replies, an approval's buttons are hidden.
      groupId: plan.channel,
      smallIcon: "ic_notification",
      showTimestamp: true,
      color: palette.light.foreground,
      category: plan.reply ? AndroidCategory.MESSAGE : undefined,
      style: plan.reply
        ? {
            type: AndroidStyle.MESSAGING,
            person: { name: "You" },
            title: plan.title,
            messages: [
              {
                text: plan.body,
                timestamp: Date.now(),
                person: { name: plan.title, id: data.teammateId, bot: true },
              },
            ],
          }
        : plan.body
          ? { type: AndroidStyle.BIGTEXT, text: plan.body }
          : undefined,
      pressAction: { id: "default", launchActivity: "default" },
      actions: plan.actions.map((action) => ({
        title: action.title,
        pressAction: action.opensApp
          ? { id: action.id, launchActivity: "default" }
          : { id: action.id },
        ...(action.input
          ? { input: { placeholder: action.input.placeholder, allowFreeFormInput: true } }
          : {}),
      })),
    },
  });
}

/**
 * Clear what was said in a chat once you're looking at it. Approvals stay: they still need you.
 * So does a reply that wasn't sent: its notification is the only copy of what you typed.
 */
export async function clearChatNotifications(
  chatId: string,
  isVisible: () => boolean,
): Promise<void> {
  const shown = await notifee.getDisplayedNotifications();
  if (!isVisible()) return;
  await Promise.all(
    shown
      .filter(({ id, notification }) => id && notification.data?.chatId === chatId)
      .filter(({ notification }) => !notification.data?.approvalId)
      .filter(({ notification }) => notification.data?.unsentReply !== "true")
      .map(({ id }) => notifee.cancelDisplayedNotification(id!)),
  );
}

async function decide(approvalId: string, decision: ApprovalDecision): Promise<DecideOutcome> {
  const result = await safe(api.approvals.decide({ approvalId, decision, alwaysAllow: null }));
  if (!result.error) return { kind: "decided", status: decision };
  if (isDefinedError(result.error) && result.error.code === "ALREADY_DECIDED")
    return {
      kind: "already",
      status: result.error.data.status as "approved" | "denied" | "expired",
    };
  // The server refuses this build: nothing was decided, and the notification says which side to
  // update instead of that open-bot couldn't be reached.
  if (isVersionMismatch(result.error)) return { kind: "mismatch", mismatch: result.error.mismatch };
  return { kind: "unreachable" };
}

/**
 * A reply to a chat with unsent messages goes into the outbox after them, so it can't arrive
 * before what you wrote earlier; true when it did. The notification says it's waiting. Only while
 * the app runs signed in (`outboxSenderActive`), so something sends it, and only when none of
 * them was refused, which would hold it until you act in the app: otherwise it goes at once, as
 * a reply always did.
 */
async function queuedBehind(
  notification: Notification,
  chatId: string,
  teammateId: string,
  text: string,
): Promise<boolean> {
  await outboxLoaded();
  const waiting = getOutbox().items.filter((item) => item.chatId === chatId);
  if (!waiting.length || !outboxSenderActive() || waiting.some((item) => item.failed)) return false;
  const queued = await enqueueMessage({
    userId: waiting[0]!.userId,
    chatId,
    text: text.trim(),
    mentions: [teammateId],
    attachments: [],
    files: [],
  }).then(
    () => true,
    () => false,
  );
  // On disk before the notification says it's queued: Android may end this handler's process.
  if (queued) await outboxSaved();
  // No room in the outbox: it's sent at once instead, as before.
  if (!queued) return false;
  const outcome = replyQueuedText(waiting.length, text);
  await notifee.displayNotification({
    id: notification.id,
    title: outcome.title,
    body: outcome.body,
    data: { url: replyChatUrl(undefined, chatId), chatId },
    android: {
      channelId: "messages",
      groupId: "messages",
      smallIcon: "ic_notification",
      showTimestamp: true,
      color: palette.light.foreground,
      pressAction: { id: "default", launchActivity: "default" },
      onlyAlertOnce: true,
      timeoutAfter: 6_000,
    },
  });
  return true;
}

/** Send what was typed into a notification's Reply, to the teammate the notification is from. */
async function sendReply(notification: Notification, text: string): Promise<void> {
  const chatId = notification.data?.replyChatId;
  const teammateId = notification.data?.replyTeammateId;
  // Nothing typed: the notification stays as it was.
  if (!notification.id || typeof chatId !== "string" || !text.trim()) return;
  if (
    typeof teammateId === "string" &&
    teammateId &&
    (await queuedBehind(notification, chatId, teammateId, text))
  )
    return;
  // Without its teammate the reply would mention nobody, and a group's lead would get it instead:
  // it isn't sent.
  const result =
    typeof teammateId === "string" && teammateId
      ? await safe(
          api.chats.send({
            clientId: Crypto.randomUUID(),
            chatId,
            text,
            attachments: [],
            mentions: [teammateId],
          }),
        )
      : { error: new Error("The notification doesn't say who it's from.") };
  const sent = !result.error;
  // A build the server refuses keeps what you typed, like any reply that didn't go, and says why.
  const outcome = replyText(
    sent,
    text,
    isVersionMismatch(result.error) ? result.error.mismatch : null,
  );
  const url = typeof notification.data?.url === "string" ? notification.data.url : undefined;
  await notifee.displayNotification({
    // Sent, it replaces the notification replied to. Unsent, it's a notification of its own (and
    // the one replied to goes): a later push about the same run reuses that one's id.
    id: sent ? notification.id : unsentReplyId(notification.id, text),
    title: outcome.title,
    body: outcome.body,
    // Without the reply fields: this one is about the reply, so it has no Reply of its own.
    // Unsent, it shows what you typed until you dismiss it, even once you open the chat, and opens
    // that chat (not a page the notification was about).
    data: sent
      ? { url: url ?? "/", chatId }
      : { url: replyChatUrl(url, chatId), chatId, unsentReply: "true" },
    android: {
      channelId: "messages",
      groupId: "messages",
      smallIcon: "ic_notification",
      showTimestamp: true,
      color: palette.light.foreground,
      pressAction: { id: "default", launchActivity: "default" },
      onlyAlertOnce: true,
      ...(sent
        ? { timeoutAfter: 4_000 }
        : { autoCancel: false, style: { type: AndroidStyle.BIGTEXT, text: outcome.body } }),
    },
  });
  if (!sent) await notifee.cancelNotification(notification.id);
}

/**
 * A button on a notification was pressed. Approve and Deny decide right here, without opening
 * the app, and Reply sends what you typed; then the notification says how it went.
 */
export async function handleNotificationEvent({ type, detail }: Event): Promise<void> {
  if (type !== EventType.ACTION_PRESS) return;
  const action = detail.pressAction?.id as ActionId | undefined;
  const notification = detail.notification;
  if (action === "reply" && notification) {
    await sendReply(notification, detail.input ?? "");
    return;
  }
  const approvalId = notification?.data?.approvalId;
  if (!notification?.id || typeof approvalId !== "string") return;
  if (action !== "approve" && action !== "deny") return;
  const outcome = await decide(approvalId, action === "approve" ? "approved" : "denied");
  const text = outcomeText(outcome);
  // Not decided: the notification stays, and says what to do instead of what it was about.
  const unreachable = outcome.kind === "unreachable" || outcome.kind === "mismatch";
  const replacement: Notification = {
    id: notification.id,
    title: text.title,
    body: unreachable ? text.body : notification.title,
    data: notification.data,
    android: {
      channelId: "approvals",
      groupId: "approvals",
      smallIcon: "ic_notification",
      showTimestamp: true,
      color: palette.light.foreground,
      pressAction: { id: "default", launchActivity: "default" },
      onlyAlertOnce: true,
      // A decision only needs a moment's confirmation; a failure stays until you open it.
      ...(unreachable ? {} : { timeoutAfter: 4_000 }),
    },
  };
  await notifee.displayNotification(replacement);
}
