import { symmetricEncrypt } from "better-auth/crypto";
import type { Jwk } from "better-auth/plugins";
import { describe, expect, it, vi } from "vitest";
import { usableSigningKeys } from "./signing-keys";

const BEFORE = "the-secret-before-the-change-0123456789";
const NOW = "the-secret-after-the-change-9876543210";

/** A key as Better Auth stores it: its private half encrypted with `secret`. */
async function key(id: string, secret: string): Promise<Jwk> {
  const encrypted = await symmetricEncrypt({ key: secret, data: JSON.stringify({ d: id }) });
  return {
    id,
    publicKey: JSON.stringify({ x: id }),
    privateKey: JSON.stringify(encrypted),
    createdAt: new Date(),
  } as Jwk;
}

/** The part of Better Auth's endpoint context `getJwks` uses. */
function context(keys: Jwk[], secret: string) {
  const findMany = vi.fn(async () => keys);
  return {
    findMany,
    ctx: { context: { adapter: { findMany }, secretConfig: secret } } as never,
  };
}

describe("usableSigningKeys", () => {
  it("leaves out a key from before BETTER_AUTH_SECRET changed, and says once which row to delete", async () => {
    const keys = [await key("old", BEFORE), await key("new", NOW)];
    const log = vi.fn();
    const getJwks = usableSigningKeys(log);
    const { ctx, findMany } = context(keys, NOW);

    expect((await getJwks(ctx))?.map((k) => k.id)).toEqual(["new"]);
    expect(await getJwks(ctx)).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith({ model: "jwks" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("delete from jwks where id = 'old';");
  });

  it("keeps every key the secret decrypts, and logs nothing", async () => {
    const keys = [await key("a", NOW), await key("b", NOW)];
    const log = vi.fn();
    const { ctx } = context(keys, NOW);
    expect((await usableSigningKeys(log)(ctx))?.map((k) => k.id)).toEqual(["a", "b"]);
    expect(log).not.toHaveBeenCalled();
  });
});
