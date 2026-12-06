import "server-only";
import { symmetricDecrypt } from "better-auth/crypto";
import type { Jwk, JwtOptions } from "better-auth/plugins";

type GetJwks = NonNullable<NonNullable<JwtOptions["adapter"]>["getJwks"]>;
type Context = Parameters<GetJwks>[0];

/**
 * The keys that sign ChatGPT's access tokens (`jwks`), leaving out any that `BETTER_AUTH_SECRET`
 * can't decrypt: ones made before the secret changed.
 *
 * Better Auth signs with the newest key, and fails when it can't decrypt it. It rotates the
 * refresh token at the same time, so that failed request would also cost ChatGPT its refresh
 * token, and the owner would have to allow it again. Without the old keys, Better Auth makes a new
 * one at the first token request and signs with it. An access token signed with an old key is
 * refused, as its key is no longer published, and ChatGPT refreshes it.
 *
 * Each key is tried once per process. One that can't be decrypted is logged once, with the rows to
 * delete.
 */
export function usableSigningKeys(log: (line: string) => void = console.warn): GetJwks {
  const decryptable = new Map<string, Promise<boolean>>();
  return async (ctx: Context) => {
    const keys = await ctx.context.adapter.findMany<Jwk>({ model: "jwks" });
    const usable = await Promise.all(
      keys.map((key) => {
        let check = decryptable.get(key.id);
        if (!check) {
          check = canDecrypt(ctx, key).then((ok) => {
            if (!ok) log(undecryptableKeyLine(key.id));
            return ok;
          });
          decryptable.set(key.id, check);
        }
        return check;
      }),
    );
    return keys.filter((_, index) => usable[index]);
  };
}

async function canDecrypt(ctx: Context, key: Jwk): Promise<boolean> {
  try {
    await symmetricDecrypt({ key: ctx.context.secretConfig, data: JSON.parse(key.privateKey) });
    return true;
  } catch {
    return false;
  }
}

/** What the log says about a signing key made with an earlier `BETTER_AUTH_SECRET`. */
export function undecryptableKeyLine(id: string): string {
  return (
    `${new Date().toISOString()} WARN [open-bot]: Signing key ${id} in jwks was encrypted with an earlier ` +
    "BETTER_AUTH_SECRET, so ChatGPT's tokens are signed with a new key. " +
    `Delete the old one: delete from jwks where id = '${id}';`
  );
}
