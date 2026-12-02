import { vaultKindSchema } from "@open-bot/domain";
import { id, teammateAccessSchema } from "./base";
import { z } from "zod";

/** A login or card in the vault, as the app shows it: never the secret itself. */
export const vaultItemViewSchema = z.object({
  id: z.string(),
  kind: vaultKindSchema,
  name: z.string(),
  /** The login's site, like github.com. */
  domain: z.string().nullable(),
  /** The username, or "Visa •••• 4242". */
  hint: z.string(),
  /** The teammates that may use it, or null for every teammate. */
  teammateIds: z.array(z.string()).nullable(),
  lastUsedAt: z.string().nullable(),
  updatedAt: z.string(),
});
export type VaultItemView = z.infer<typeof vaultItemViewSchema>;

/** The fields a login or card secret has; each kind uses its own. */
export const VAULT_SECRET_FIELDS = [
  "username",
  "password",
  "number",
  "expiry",
  "cvc",
  "name",
  "zip",
] as const;

/**
 * A new login or card, under an id the client made for it and keeps for retries: sending it again
 * after an answer that never came finds the item the first one made, instead of adding another.
 */
export const vaultItemCreateSchema = z.object({
  id,
  kind: vaultKindSchema,
  name: z.string().trim().min(1, "Give it a name.").max(80),
  /** The login's site, like github.com; ignored for a card. */
  domain: z.string().max(300),
  teammateIds: teammateAccessSchema,
  /** The secret's fields. */
  secret: z.partialRecord(z.enum(VAULT_SECRET_FIELDS), z.string().max(500)),
});
export type VaultItemCreate = z.infer<typeof vaultItemCreateSchema>;
/** A secret's fields, as a client sends them. */
export type VaultSecretInput = VaultItemCreate["secret"];

/**
 * Whether a patch's secret changes anything: a field given empty keeps what's saved, so it counts
 * only with a value, except the username, which an empty one clears (and the worker refuses).
 */
const changesSecret = (secret: VaultSecretInput | undefined) =>
  secret !== undefined &&
  Object.entries(secret).some(([field, value]) => field === "username" || value.trim() !== "");

/**
 * A change to a saved login or card, and nothing else: what's left out stays as it is, so an edit
 * made elsewhere meanwhile to another field isn't undone. A secret field given empty keeps what's
 * saved, except the username, which can't be emptied.
 */
export const vaultItemPatchSchema = z
  .object({
    itemId: id,
    name: vaultItemCreateSchema.shape.name.optional(),
    /** A login's site; refused for a card. */
    domain: z.string().max(300).optional(),
    teammateIds: teammateAccessSchema.optional(),
    secret: vaultItemCreateSchema.shape.secret.optional(),
  })
  .refine(
    (patch) =>
      patch.name !== undefined ||
      patch.domain !== undefined ||
      patch.teammateIds !== undefined ||
      changesSecret(patch.secret),
    { message: "Say what to change." },
  );
export type VaultItemPatch = z.infer<typeof vaultItemPatchSchema>;
