import type { ChatSummary } from "@open-bot/api";
import { groupChatsInOrder } from "@open-bot/domain";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { queryKeys } from "../../lib/query";
import { reorderGroupsOptimistically } from "./group-order";

const chat = (id: string, kind: ChatSummary["kind"], position: number | null) =>
  ({ id, kind, position }) as ChatSummary;
const chats = () => [
  chat("trip", "group", 0),
  chat("rex", "direct", null),
  chat("launch", "group", 1),
];
const groups = (client: QueryClient) =>
  groupChatsInOrder(client.getQueryData<ChatSummary[]>(queryKeys.chats) ?? []).map((c) => c.id);

describe("putting group chats in your order", () => {
  it("moves them at once, while the write is on its way", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.chats, chats());
    let seen: string[] | undefined;
    const error = await reorderGroupsOptimistically(client, ["launch", "trip"], async () => {
      seen = groups(client);
      return { error: null };
    });
    expect(error).toBeNull();
    expect(seen).toEqual(["launch", "trip"]);
    expect(client.getQueryData<ChatSummary[]>(queryKeys.chats)?.[1]?.position).toBeNull();
  });

  it("reads the chats again when the write fails, which puts back the server's order", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.chats, chats());
    const screen = new QueryObserver(client, {
      queryKey: queryKeys.chats,
      queryFn: async () => chats(),
      staleTime: Infinity,
    });
    const unsubscribe = screen.subscribe(() => {});
    const error = await reorderGroupsOptimistically(client, ["launch", "trip"], async () => ({
      error: new Error("No."),
    }));
    unsubscribe();
    expect(error).toBeInstanceOf(Error);
    expect(groups(client)).toEqual(["trip", "launch"]);
  });
});
