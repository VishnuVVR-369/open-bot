import { base, id, ok } from "../base";
import { z } from "zod";
import { vaultItemCreateSchema, vaultItemPatchSchema } from "../../vault";

export const vaultContract = {
  /**
   * Add a login or card under the client's id: a retry finds the one it made (`created: false`),
   * and an id naming a different item is a 409. Its secret is encrypted.
   */
  create: base
    .route({ method: "POST", path: "/internal/vault/create" })
    .input(vaultItemCreateSchema)
    .output(z.object({ id: z.string(), created: z.boolean() })),
  /** Change only the fields given of a saved login or card. */
  patch: base
    .route({ method: "POST", path: "/internal/vault/{itemId}/patch" })
    .input(vaultItemPatchSchema)
    .output(z.object({ id: z.string() })),
  remove: base
    .route({ method: "POST", path: "/internal/vault/{itemId}/delete" })
    .input(z.object({ itemId: id }))
    .output(ok),
};
