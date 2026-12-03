import type { ChatSummary } from "@open-bot/api";
import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../lib/query";

/**
 * Puts your group chats in this order in the list at once, then writes it. A read of the chats on
 * its way is called off first, so an answer from before the drop can't move them back; a write
 * that fails reads them again, which puts back the server's order. Resolves with the error, or
 * null.
 */
export async function reorderGroupsOptimistically<E>(
  client: QueryClient,
  chatIds: readonly string[],
  write: () => Promise<{ error: E | null }>,
): Promise<E | null> {
  const key = queryKeys.chats;
  await client.cancelQueries({ queryKey: key, exact: true });
  const place = new Map(chatIds.map((id, position) => [id, position]));
  client.setQueryData<readonly ChatSummary[]>(key, (chats) =>
    chats?.map((chat) => {
      const position = place.get(chat.id);
      return position === undefined ? chat : { ...chat, position };
    }),
  );
  const { error } = await write();
  if (error) await client.invalidateQueries({ queryKey: key, exact: true });
  return error;
}
