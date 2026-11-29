import { describe, expect, it } from "vitest";
import { passwordKeyboard, revealLabel } from "./password-keyboard";

describe("a password field's keyboard", () => {
  it("can't learn a password once it's shown", () => {
    expect(passwordKeyboard(undefined, true, true)).toBe("visible-password");
    expect(passwordKeyboard("default", true, true)).toBe("visible-password");
  });

  it("stays as asked while hidden, for other fields, and for a number pad", () => {
    expect(passwordKeyboard(undefined, true, false)).toBeUndefined();
    expect(passwordKeyboard("email-address", false, true)).toBe("email-address");
    expect(passwordKeyboard("number-pad", true, true)).toBe("number-pad");
  });
});

describe("a hidden field's eye", () => {
  it("names the field it shows, so a card's security code isn't called a password", () => {
    expect(revealLabel(false, "Security code")).toBe("Show security code");
    expect(revealLabel(true, "Security code")).toBe("Hide security code");
  });

  it("says password for a field with no name", () => {
    expect(revealLabel(false, undefined)).toBe("Show password");
    expect(revealLabel(true, "")).toBe("Hide password");
  });
});
