import { z } from "zod";
import { base, id, ok } from "../base";
import { fileListingSchema } from "../worker/views";

export const filesContract = {
  /**
   * A folder on the computer, inside `/home/agent`. Wakes the computer if it sleeps; fails with
   * `SERVICE_UNAVAILABLE` while it can't be reached.
   */
  list: base.input(z.object({ path: z.string().max(4096) })).output(fileListingSchema),
  /**
   * Add a finished upload (`PUT /api/uploads/<uploadId>`, see `uploadWithRetries`) to a folder,
   * under a name that isn't taken there; answers where it went. Adding the same upload again
   * answers the same path, so the phone can retry after a lost answer. Fails with
   * `STATE_CONFLICT` when only a fresh upload can be added (this one is gone, didn't finish, or
   * went to another folder) and `NOT_FOUND` when the folder was removed. The browser sends bytes
   * straight to a folder with `PUT /api/files/upload` instead.
   */
  add: base
    .input(z.object({ uploadId: id, dir: z.string().min(1).max(4096) }))
    .output(z.object({ path: z.string() })),
  /**
   * Delete a file or folder. Refused for folders the system needs, like an active teammate's
   * workspace.
   */
  remove: base.input(z.object({ path: z.string().min(1).max(4096) })).output(ok),
};
