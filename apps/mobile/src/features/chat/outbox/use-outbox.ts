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
import { uploadAttachment } from "@/features/files/uploads";
import { pendingMessages, unsentByChat, type PendingMessage } from "./pending";
import { createOutboxSender, runWhileAccepted } from "./sender";

function fileKept(uri: string): boolean {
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
    uploadAttachment(file, { signal, onProgress: () => {}, uploadId: file.uploadId }),
  fileKept,
  online: onlineNow,
  now: Date.now,
  delivered: (chatId, refetchChat) => {
    // The chat's own history refreshes from its `delivered` (`use-chat.ts`); a message the server
    // had already adds none, so that chat is refetched here.
    if (refetchChat) void queryClient.invalidateQueries({ queryKey: queryKeys.chat(chatId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
    void queryClient.invalidateQueries({ queryKey: queryKeys.home });
  },
  signedOut: () => void sessionGone(),
});
let signedInAs: string | null = null;

/**
 * Sends what's in the outbox while `userId` is signed in and the server takes this build: at
 * once, when the phone is back online, and when you come back to the app. Mounted once, in the
 * root layout.
 */
export function useOutboxSender(userId: string | null) {
  useEffect(() => {
    if (!userId) return;
    signedInAs = userId;
    const stop = runWhileAccepted(sender, userId);
    const network = subscribeOnline((online) => {
      if (online) sender.wake();
    });
    const app = AppState.addEventListener("change", (next) => {
      if (next === "active") sender.wake();
    });
    return () => {
      network();
      app.remove();
      stop();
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
