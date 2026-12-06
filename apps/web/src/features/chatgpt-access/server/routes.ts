import "server-only";
import { errorFields } from "@open-bot/db";
import { os } from "@/lib/server/api/rpc";
import { revokeChatgptClients } from "@/lib/server/auth";
import { worker } from "@/lib/server/worker";
import { getChatgptAccess } from "./queries";

/** ChatGPT's access to open-bot, as Settings shows it (`contract.chatgptAccess`). */
export function chatgptAccessRoutes() {
  return {
    chatgptAccess: {
      status: os.chatgptAccess.status.handler(() => getChatgptAccess()),
      disconnect: os.chatgptAccess.disconnect.handler(async () => {
        await revokeChatgptClients();
        // Its event subscriptions end too, and their pending events go to your phone. Should the
        // worker miss this, it checks consent on every send, so it sends no event to a client
        // without it, and ends the subscriptions on its next sweep.
        await worker.chatgptEvents
          .prune()
          .catch((error) =>
            console.warn("ending ChatGPT's subscriptions failed", errorFields(error)),
          );
        return { ok: true as const };
      }),
    },
  };
}
