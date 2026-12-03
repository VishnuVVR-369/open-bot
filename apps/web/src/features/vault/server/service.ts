import "server-only";
import type { ApiInputs, ApiOutputs } from "@open-bot/api";
import { ApiError } from "@/lib/server/api/errors";
import { worker, WorkerError } from "@/lib/server/worker";

/**
 * Add a login or card under the client's id, so a retry finds the one it made. The worker's 409
 * is an id already used for a different item (`CONFLICT`).
 */
export async function createVaultItem(
  input: ApiInputs["vault"]["create"],
): Promise<ApiOutputs["vault"]["create"]> {
  try {
    return await worker.vault.create(input);
  } catch (error) {
    if (error instanceof WorkerError && error.status === 409)
      throw new ApiError("CONFLICT", error.message);
    throw error;
  }
}
