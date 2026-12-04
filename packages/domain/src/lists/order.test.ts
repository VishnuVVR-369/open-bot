import { describe, expect, it } from "vitest";
import { dropBefore, groupChatsInOrder, inOrder, listOrder, moveBy } from "./order";

describe("listOrder", () => {
  it("puts the given ids first, once each, then the rest in their order", () => {
    expect(listOrder(["a", "b", "c", "d"], ["c", "a", "c"])).toEqual(["c", "a", "b", "d"]);
  });

  it("keeps an id the list doesn't have yet, so a teammate can join from another list", () => {
    expect(listOrder(["a", "b"], ["b", "x", "a"])).toEqual(["b", "x", "a"]);
  });
});

describe("moveBy", () => {
  it("swaps a row with its neighbour", () => {
    expect(moveBy(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveBy(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
  });

  it("leaves the list as it is at either end, or for a row it doesn't have", () => {
    expect(moveBy(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveBy(["a", "b"], "b", 1)).toEqual(["a", "b"]);
    expect(moveBy(["a", "b"], "x", 1)).toEqual(["a", "b"]);
  });
});

describe("dropBefore", () => {
  it("moves a row to just before another, up or down", () => {
    expect(dropBefore(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(dropBefore(["a", "b", "c", "d"], "a", "d")).toEqual(["b", "c", "a", "d"]);
  });

  it("puts it last with no row after it, or one the list doesn't have", () => {
    expect(dropBefore(["a", "b", "c"], "a", null)).toEqual(["b", "c", "a"]);
    expect(dropBefore(["a", "b"], "x", "gone")).toEqual(["a", "b", "x"]);
  });

  it("brings in a row from another list", () => {
    expect(dropBefore(["a", "b"], "x", "b")).toEqual(["a", "x", "b"]);
  });
});

describe("inOrder", () => {
  const row = (id: string, list: string) => ({ id, list });
  it("reorders only the picked rows, each in a slot one of them had", () => {
    const items = [row("a", "one"), row("x", "two"), row("b", "one"), row("c", "one")];
    const moved = inOrder(items, ["c", "a", "b"], (item) => item.list === "one");
    expect(moved.map((item) => item.id)).toEqual(["c", "x", "a", "b"]);
  });

  it("keeps picked rows left out of the order after the given ones", () => {
    const items = [row("a", "one"), row("b", "one"), row("c", "one")];
    expect(inOrder(items, ["c"], (item) => item.list === "one").map((item) => item.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });
});

describe("groupChatsInOrder", () => {
  it("keeps only group chats, lowest position first", () => {
    const chats = [
      { id: "g2", kind: "group", position: 1 },
      { id: "d", kind: "direct", position: null },
      { id: "g1", kind: "group", position: -1 },
    ];
    expect(groupChatsInOrder(chats).map((chat) => chat.id)).toEqual(["g1", "g2"]);
  });
});
