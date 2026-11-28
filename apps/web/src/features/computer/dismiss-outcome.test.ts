import { describe, expect, it } from "vitest";
import { dismissNotice } from "./dismiss-outcome";

describe("dismissNotice", () => {
  it("says nothing when the request was dismissed, also from a web server that doesn't say", () => {
    expect(dismissNotice({ ok: true, data: { ok: true, dismissed: true } })).toBeNull();
    expect(dismissNotice({ ok: true, data: { ok: true } })).toBeNull();
  });

  it("says it was already taken over when you took over for it first", () => {
    expect(dismissNotice({ ok: true, data: { ok: true, dismissed: false } })).toMatchObject({
      kind: "taken",
      title: "Already taken over",
    });
  });

  it("shows the server's error", () => {
    expect(dismissNotice({ ok: false, error: "The screen is busy." })).toEqual({
      kind: "error",
      message: "The screen is busy.",
    });
  });
});
