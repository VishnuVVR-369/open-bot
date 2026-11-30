import type { MessageView } from "@open-bot/api";
import { File } from "expo-file-system";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { api } from "@/lib/api";
import { onlineNow, subscribeOnline, useOnline } from "@/lib/network";
import {
  enqueueMessage,
  getOutbox,
  OutboxError,
  subscribeOutbox,
  type NewOutboxMessage,
  type OutboxItem,
  type OutboxState,
} from "@/lib/outbox";
import { queryClient, queryKeys } from "@/lib/query";
import { sessionGone } from "@/lib/session";
import { uploadAttachment } from "../uploads";
import { pendingMessages, unsentByChat, type PendingMessage } from "./pending";
import { createOutboxSender } from "./sender";

function keptFileExists(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** The one sender: the app has one outbox. */
const sender = createOutboxSender({
  send: (input, signal) => api.chats.send(input, { signal }),
  upload: (file, signal) =>
    // The copy kept for it is gone (the app's storage cleared): only its words can still change,
    // so it says to write it again rather than pick the file again.
    keptFileExists(file.uri)
      ? uploadAttachment(file, { signal, onProgress: () => {}, uploadId: file.uploadId })
      : Promise.resolve({
          kind: "failed",
          message: "It's no longer on the phone. Delete this message and attach it again.",
        }),
  online: onlineNow,
  now: Date.now,
  delivered: () => {
    // The chat's own history refreshes from its `delivered` (`use-chat.ts`).
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
    void queryClient.invalidateQueries({ queryKey: queryKeys.home });
  },
  signedOut: () => void sessionGone(),
});
let signedInAs: string | null = null;

/**
 * Sends what's in the outbox while `userId` is signed in: at once, when the phone is back online,
 * and when you come back to the app. Mounted once, in the root layout.
 */
export function useOutboxSender(userId: string | null) {
  useEffect(() => {
    if (!userId) return;
    signedInAs = userId;
    void sender.start(userId);
    const network = subscribeOnline((online) => {
      if (online) sender.wake();
    });
    const app = AppState.addEventListener("change", (next) => {
      if (next === "active") sender.wake();
    });
    return () => {
      network();
      app.remove();
      sender.stop();
      if (signedInAs === userId) signedInAs = null;
    };
  }, [userId]);
}

/**
 * Keep a message to send from this phone, after any you wrote before it in that chat. Throws
 * `OutboxError` (with words for you) when it can't be kept.
 */
export async function queueMessage(message: Omit<NewOutboxMessage, "userId">): Promise<OutboxItem> {
  if (!signedInAs) throw new OutboxError("Sign in to send messages.");
  return enqueueMessage({ ...message, userId: signedInAs });
}

export function useOutbox(): OutboxState {
  return useSyncExternalStore(subscribeOutbox, getOutbox);
}

const NONE: readonly (MessageView & { clientId: string })[] = [];

/** A chat's unsent messages, where each stands, and what the server answered for sent ones. */
export function useChatOutbox(chatId: string) {
  const { items, sending, delivered } = useOutbox();
  const online = useOnline();
  const pending = useMemo<PendingMessage[]>(
    () =>
      pendingMessages(
        items.filter((item) => item.chatId === chatId),
        sending,
        online,
      ),
    [items, sending, online, chatId],
  );
  return { pending, delivered: delivered[chatId] ?? NONE };
}

/** What's unsent, by chat. */
export function useUnsent() {
  const { items } = useOutbox();
  return useMemo(() => unsentByChat(items), [items]);
}
