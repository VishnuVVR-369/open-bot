import "server-only";
import type { ApiInputs } from "@open-bot/api";
import { worker } from "@/lib/server/worker";

type Inputs = ApiInputs["push"];

/**
 * Registers the phone's token for the session that sent it, so the phone gets nothing once that
 * session has ended.
 */
export function registerPushDevice(input: Inputs["registerDevice"], sessionId: string) {
  return worker.push.registerNative({ ...input, sessionId });
}

export async function unregisterPushDevice(input: Inputs["unregisterDevice"]) {
  await worker.push.unregisterNative(input);
  return { ok: true as const };
}

export async function sendTestPush() {
  return worker.push.test();
}
