import { z } from "zod";

/**
 * Whether ChatGPT can act for you through open-bot's MCP endpoint: the access you allowed it on
 * the consent page, until you disconnect it in Settings.
 */
export const chatgptAccessViewSchema = z.object({
  connected: z.boolean(),
  /** When you first allowed it, or null while it isn't connected. */
  connectedAt: z.string().nullable(),
  /** When ChatGPT last got a refresh token: on connecting, and about hourly while it works. */
  lastActiveAt: z.string().nullable(),
  /**
   * Whether ChatGPT is listening for events now (a live subscription): notifications then go to
   * ChatGPT first, and to your phone and browsers only when it can't be reached.
   */
  alertsToChatgpt: z.boolean(),
});
export type ChatgptAccessView = z.infer<typeof chatgptAccessViewSchema>;
