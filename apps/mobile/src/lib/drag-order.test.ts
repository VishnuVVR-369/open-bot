import { describe, expect, it } from "vitest";
import { droppedOrder, nearestGap, type RowFrame } from "./drag-order";

// Two lists on screen: "none" (a, b), then a heading, then "work" (c, d).
const rows: RowFrame[] = [
  { id: "a", list: "none", y: 100, height: 60 },
  { id: "b", list: "none", y: 160, height: 60 },
  { id: "c", list: "work", y: 280, height: 60 },
  { id: "d", list: "work", y: 340, height: 60 },
];
const lists = new Map([
  ["none", ["a", "b"]],
  ["work", ["c", "d"]],
]);

describe("nearestGap", () => {
  // Rows are 60 tall: a dragged row's leading edge is its top going up, its bottom going down.
  it("lands above the first row whose middle the leading edge hasn't passed", () => {
    expect(nearestGap(rows, "d", 105)).toEqual({ list: "none", before: "a", y: 100 });
    expect(nearestGap(rows, "a", 290)).toEqual({ list: "work", before: "c", y: 280 });
  });

  it("takes a neighbour's place once it covers half of it", () => {
    // b dragged up 31: its top passes a's middle (130), so it goes above a; 29 isn't enough.
    expect(nearestGap(rows, "b", 129)).toEqual({ list: "none", before: "a", y: 100 });
    expect(nearestGap(rows, "b", 131)).toEqual({ list: "none", before: null, y: 160 });
    // a dragged down 31: its bottom passes b's middle (190), so it goes under b; 29 isn't enough.
    expect(nearestGap(rows, "a", 191)).toEqual({ list: "none", before: null, y: 220 });
    expect(nearestGap(rows, "a", 189)).toEqual({ list: "none", before: "b", y: 160 });
  });

  it("lands under the last row of a list, above the next list's heading", () => {
    expect(nearestGap(rows, "c", 225)).toEqual({ list: "none", before: null, y: 220 });
    expect(nearestGap(rows, "a", 420)).toEqual({ list: "work", before: null, y: 400 });
  });

  it("never lands on the dragged row itself", () => {
    // Dragging b up a little: the place under a is where it was.
    expect(nearestGap(rows, "b", 159)).toEqual({ list: "none", before: null, y: 160 });
    expect(nearestGap([rows[0]!], "a", 100)).toBeNull();
  });
});

describe("droppedOrder", () => {
  it("is the new list, moved in its own list or brought in from another", () => {
    expect(droppedOrder(lists, "none", "b", { list: "none", before: "a", y: 0 })).toEqual([
      "b",
      "a",
    ]);
    expect(droppedOrder(lists, "none", "a", { list: "work", before: "d", y: 0 })).toEqual([
      "c",
      "a",
      "d",
    ]);
  });

  it("is null when the row goes back where it was", () => {
    expect(droppedOrder(lists, "none", "a", { list: "none", before: "b", y: 0 })).toBeNull();
    expect(droppedOrder(lists, "none", "b", { list: "none", before: null, y: 0 })).toBeNull();
  });
});
