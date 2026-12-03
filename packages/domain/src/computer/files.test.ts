import { describe, expect, it } from "vitest";
import { splitComputerPaths } from "./files";

describe("splitComputerPaths", () => {
  it("finds files on the computer, without trailing punctuation", () => {
    expect(
      splitComputerPaths("Saved to /home/agent/shared/report.md. Also /home/agent/x/"),
    ).toEqual([
      { text: "Saved to ", path: false },
      { text: "/home/agent/shared/report.md", path: true },
      { text: ". Also /home/agent/x/", path: false },
    ]);
  });
  it("leaves text without paths alone", () => {
    expect(splitComputerPaths("nothing here")).toEqual([{ text: "nothing here", path: false }]);
  });
});
