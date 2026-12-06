import { os } from "../../core/rpc";
import type { ChatgptEvents } from "./service";

/**
 * ChatGPT's event subscriptions, as the web app's MCP endpoint asks (`workerContract.chatgptEvents`).
 * Each answer is MCP's own: a result, or the JSON-RPC error to send back.
 */
export function chatgptEventRoutes(events: ChatgptEvents) {
  return {
    subscribe: os.chatgptEvents.subscribe.handler(({ input }) => events.subscribe(input)),
    unsubscribe: os.chatgptEvents.unsubscribe.handler(({ input }) => events.unsubscribe(input)),
    prune: os.chatgptEvents.prune.handler(async () => ({
      ok: true as const,
      removed: await events.prune(),
    })),
  };
}
