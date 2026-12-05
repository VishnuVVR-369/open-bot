import "server-only";
import { os } from "@/lib/server/api/rpc";
import { revokeChatgptClients } from "@/lib/server/auth";
import { getChatgptAccess } from "./queries";

/** ChatGPT's access to open-bot, as Settings shows it (`contract.chatgptAccess`). */
export function chatgptAccessRoutes() {
  return {
    chatgptAccess: {
      status: os.chatgptAccess.status.handler(() => getChatgptAccess()),
      disconnect: os.chatgptAccess.disconnect.handler(async () => {
        await revokeChatgptClients();
        return { ok: true as const };
      }),
    },
  };
}
