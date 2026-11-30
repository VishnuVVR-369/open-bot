import "server-only";
import { ApiError } from "@/lib/server/api/errors";
import { os } from "@/lib/server/api/rpc";
import { FINISHING_UPDATE, isMissingRoute, worker } from "@/lib/server/worker";

/**
 * Files on the computer, as the browser and the phone ask (`contract.files`). The worker reads
 * and changes them on the computer; bytes go through the routes in `app/api/files`, and the
 * phone's through `app/api/uploads`, then `add`.
 */
export function fileRoutes() {
  return {
    list: os.files.list.handler(({ input }) => worker.files.list({ path: input.path })),
    add: os.files.add.handler(async ({ input }) => {
      try {
        return await worker.files.add(input, { context: { timeoutMs: 120_000 } });
      } catch (error) {
        // A worker from before `add`, for the minute a deploy takes: the upload waits for a retry.
        if (isMissingRoute(error)) throw new ApiError("BAD_REQUEST", FINISHING_UPDATE);
        throw error;
      }
    }),
    remove: os.files.remove.handler(({ input }) => worker.files.remove(input)),
  };
}
