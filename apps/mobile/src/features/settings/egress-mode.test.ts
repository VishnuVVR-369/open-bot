import { describe, expect, it } from "vitest";
import { changeEgressMode } from "./egress-mode";

function deps(save: () => Promise<unknown> = async () => ({ ok: true })) {
  const calls: string[] = [];
  return {
    calls,
    save: async (mode: string) => {
      calls.push(`save ${mode}`);
      return save();
    },
    refresh: async () => void calls.push("refresh"),
  };
}

describe("changing where the browser goes online", () => {
  it("sends nothing when the mode is the one already set", async () => {
    const { calls, save, refresh } = deps();
    const change = await changeEgressMode({ current: "prefer", next: "prefer", save, refresh });
    expect(change).toEqual({ outcome: "unchanged" });
    expect(calls).toEqual([]);
  });

  it("saves, then reads the status again", async () => {
    const { calls, save, refresh } = deps();
    const change = await changeEgressMode({ current: "prefer", next: "require", save, refresh });
    expect(change).toEqual({ outcome: "saved" });
    expect(calls).toEqual(["save require", "refresh"]);
  });

  it("says why it failed, and still reads the status again", async () => {
    const error = new Error("offline");
    const { calls, save, refresh } = deps(() => Promise.reject(error));
    const change = await changeEgressMode({ current: "prefer", next: "off", save, refresh });
    expect(change).toEqual({ outcome: "failed", error });
    expect(calls).toEqual(["save off", "refresh"]);
  });

  it("isn't thrown off by a refresh that fails", async () => {
    const change = await changeEgressMode({
      current: undefined,
      next: "off",
      save: async () => ({ ok: true }),
      refresh: () => Promise.reject(new Error("offline")),
    });
    expect(change).toEqual({ outcome: "saved" });
  });
});
