"use client";

import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/lib/client/rpc";

/** Whether ChatGPT can use open-bot; checked again when you come back to the tab. */
export function useChatgptAccess() {
  return useQuery({ ...orpc.chatgptAccess.status.queryOptions(), refetchOnWindowFocus: true });
}
