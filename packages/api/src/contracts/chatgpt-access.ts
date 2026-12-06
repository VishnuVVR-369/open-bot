import { base, ok } from "../base";
import { chatgptAccessViewSchema } from "../chatgpt-access";

export const chatgptAccessContract = {
  /** Whether ChatGPT can see your teammates through open-bot (Settings, Connections). */
  status: base.output(chatgptAccessViewSchema),
  /** Takes ChatGPT's access away at once: its tokens stop working, and it must ask you again. */
  disconnect: base.output(ok),
};
