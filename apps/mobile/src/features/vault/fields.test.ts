import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const components = path.join(import.meta.dirname, "components");

/** Each `<TextField ... />` in a source file, with the line it starts on. */
function textFields(source: string) {
  return [...source.matchAll(/<TextField\b[\s\S]*?\/>/g)].map((match) => ({
    tag: match[0],
    line: source.slice(0, match.index).split("\n").length,
  }));
}

describe("the vault's text fields", () => {
  // The label above each field is a separate Text, so TalkBack said only "Edit box" for a field
  // with no placeholder (the username), and called the name field "GitHub", its placeholder.
  it("each say what they are to TalkBack", () => {
    const unnamed = readdirSync(components)
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) =>
        textFields(readFileSync(path.join(components, file), "utf8"))
          .filter(({ tag }) => !/\baccessibilityLabel=/.test(tag))
          .map(({ line }) => `${file}:${line}`),
      );
    expect(unnamed).toEqual([]);
  });
});
