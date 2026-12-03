import "server-only";
import type { WorkerStatus } from "@open-bot/api/worker";
import { worker } from "./worker";

/** The worker's status, or null when it doesn't answer quickly. */
export async function workerStatus(): Promise<WorkerStatus | null> {
  try {
    return await worker.status.get(undefined, { context: { timeoutMs: 2_500 } });
  } catch {
    return null;
  }
}
