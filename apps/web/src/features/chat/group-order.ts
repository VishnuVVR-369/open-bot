"use client";

import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { attempt } from "@/lib/client/mutate";
import { api, orpc } from "@/lib/client/rpc";
import type { AppState } from "@/lib/types";

/**
 * Putting your group chats in your order. The rows move at once; app state is refreshed after the
 * answer, which puts back the server's order if it said no, and the `chats` event refreshes the
 * other tabs and the phone.
 */
export function useGroupChatOrder() {
  const queryClient = useQueryClient();
  return async (chatIds: string[]) => {
    const key = orpc.app.state.queryKey();
    await queryClient.cancelQueries({ queryKey: key });
    const place = new Map(chatIds.map((id, position) => [id, position]));
    queryClient.setQueryData<AppState>(key, (state) =>
      state
        ? {
            ...state,
            chats: state.chats.map((chat) =>
              place.has(chat.id) ? { ...chat, position: place.get(chat.id)! } : chat,
            ),
          }
        : state,
    );
    const result = await attempt(api.chats.reorderGroups({ chatIds }));
    if (!result.ok) toast.error("Couldn't move the group chat", { description: result.error });
    await queryClient.invalidateQueries({ queryKey: key });
    return result.ok;
  };
}
