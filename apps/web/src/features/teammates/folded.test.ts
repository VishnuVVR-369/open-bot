import { describe, expect, it } from "vitest";
import { parseFolded, toggleFolded } from "./folded";

describe("folded areas", () => {
  it("folds an area and opens it again", () => {
    const folded = toggleFolded("[]", "career", ["career", "finance"]);
    expect(parseFolded(folded)).toEqual(["career"]);
    expect(parseFolded(toggleFolded(folded, "career", ["career", "finance"]))).toEqual([]);
  });

  it("forgets areas that were deleted", () => {
    expect(
      parseFolded(toggleFolded('["gone","career"]', "finance", ["career", "finance"])),
    ).toEqual(["career", "finance"]);
  });

  it("reads anything but a list of ids as none folded", () => {
    expect(parseFolded("not json")).toEqual([]);
    expect(parseFolded('{"career":true}')).toEqual([]);
    expect(parseFolded('["career",3]')).toEqual(["career"]);
  });
});
