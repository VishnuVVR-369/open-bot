import type { KeyboardTypeOptions } from "react-native";

/**
 * The keyboard for a password field. Shown, it's the visible-password keyboard, which learns
 * nothing and suggests nothing, so a revealed password never ends up in the keyboard's dictionary.
 * A number pad (a card's security code) stays one: it has no dictionary.
 */
export function passwordKeyboard(
  keyboardType: KeyboardTypeOptions | undefined,
  password: boolean,
  shown: boolean,
): KeyboardTypeOptions | undefined {
  if (!password || !shown) return keyboardType;
  return keyboardType === undefined || keyboardType === "default"
    ? "visible-password"
    : keyboardType;
}

/**
 * What the eye beside a hidden field says: what it shows or hides, by the field's own name ("Show
 * security code"), or "password" for a field that has none.
 */
export function revealLabel(shown: boolean, field: string | undefined): string {
  const what = field ? field.charAt(0).toLowerCase() + field.slice(1) : "password";
  return `${shown ? "Hide" : "Show"} ${what}`;
}
