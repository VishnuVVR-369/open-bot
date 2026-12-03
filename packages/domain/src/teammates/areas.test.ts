import { describe, expect, it } from "vitest";
import {
  areaInputSchema,
  areaSuggestions,
  arrangeInArea,
  areaSummary,
  groupByArea,
  sameAreaName,
  SUGGESTED_AREAS,
} from "./areas";
import type { RunStatus } from "../timeline/timeline";

const career = { id: "career", name: "Career", emoji: "💼" };
const finance = { id: "finance", name: "Finance", emoji: "💰" };

const member = (id: string, areaId: string | null, isLead = false) => ({ id, areaId, isLead });
const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

describe("groupByArea", () => {
  it("keeps each area's teammates in their order, and every area, the empty ones too", () => {
    const groups = groupByArea(
      [member("scout", "career"), member("quill", "career"), member("ledger", "finance")],
      [career, finance, { id: "health", name: "Health", emoji: "" }],
    );
    expect(groups.areas.map((group) => [group.area.id, ids(group.teammates)])).toEqual([
      ["career", ["scout", "quill"]],
      ["finance", ["ledger"]],
      ["health", []],
    ]);
    expect(groups.loose).toEqual([]);
  });

  it("puts teammates in no area above the areas, in their order, the lead with the rest", () => {
    const groups = groupByArea(
      [member("errand", null), member("scout", "career"), member("atlas", null, true)],
      [career],
    );
    expect(ids(groups.loose)).toEqual(["errand", "atlas"]);
  });

  it("keeps a lead with an area in that area", () => {
    const groups = groupByArea([member("atlas", "career", true)], [career]);
    expect(groups.loose).toEqual([]);
    expect(ids(groups.areas[0]!.teammates)).toEqual(["atlas"]);
  });

  it("counts a teammate whose area is gone as in none", () => {
    const groups = groupByArea([member("scout", "deleted")], [career]);
    expect(ids(groups.loose)).toEqual(["scout"]);
  });

  it("treats a missing area id, from a server before areas, as none", () => {
    const team: { id: string; areaId?: string | null }[] = [{ id: "a" }];
    expect(ids(groupByArea(team, [career]).loose)).toEqual(["a"]);
  });
});

describe("arrangeInArea", () => {
  it("reorders an area's list and brings in a teammate from another list where it was dropped", () => {
    const team = [
      member("atlas", null, true),
      member("scout", "career"),
      member("errand", null),
      member("quill", "career"),
    ];
    const arranged = arrangeInArea(team, "career", ["quill", "errand", "scout"]);
    const groups = groupByArea(arranged, [career]);
    expect(ids(groups.areas[0]!.teammates)).toEqual(["quill", "errand", "scout"]);
    expect(ids(groups.loose)).toEqual(["atlas"]);
  });

  it("reorders the teammates in no area, the lead like any other", () => {
    const team = [member("atlas", null, true), member("errand", null), member("scout", "career")];
    const groups = groupByArea(arrangeInArea(team, null, ["errand", "atlas"]), [career]);
    expect(ids(groups.loose)).toEqual(["errand", "atlas"]);
    expect(ids(groups.areas[0]!.teammates)).toEqual(["scout"]);
  });
});

const busy = (status: RunStatus | null, waitingFor: "approval" | "takeover" | null = null) => ({
  activeRun: status ? { chatId: "c", status, waitingFor } : null,
});

describe("areaSummary", () => {
  it("says who needs you first, then who is working", () => {
    expect(areaSummary([busy("waiting", "approval"), busy("running"), busy(null)])).toEqual({
      label: "1 needs you · 1 working",
      needsYou: 1,
      working: 1,
    });
    expect(areaSummary([busy("waiting", "approval"), busy("waiting", "takeover")]).label).toBe(
      "2 need you",
    );
  });

  it("is quiet when nobody is doing anything, and says when the area is empty", () => {
    expect(areaSummary([busy(null), busy(null)]).label).toBe("All quiet");
    expect(areaSummary([]).label).toBe("No teammates yet");
  });

  it("counts nobody as working while the computer is offline", () => {
    const summary = areaSummary([busy("running"), busy("waiting", "approval"), busy(null)], false);
    expect(summary).toEqual({ label: "1 needs you · 2 paused", needsYou: 1, working: 0 });
  });
});

describe("areas' names", () => {
  it("compares names as people read them", () => {
    expect(sameAreaName(" finance", "Finance")).toBe(true);
    expect(sameAreaName("Finance", "Finances")).toBe(false);
  });

  it("offers only the suggestions you don't have yet", () => {
    const left = areaSuggestions([{ name: "career" }, { name: "Side projects" }]);
    expect(left.map((area) => area.name)).toEqual(
      SUGGESTED_AREAS.filter((area) => area.name !== "Career").map((area) => area.name),
    );
  });

  it("takes a name and one emoji or none", () => {
    expect(areaInputSchema.parse({ name: "  Career ", emoji: "💼" })).toEqual({
      name: "Career",
      emoji: "💼",
    });
    expect(areaInputSchema.safeParse({ name: "Career", emoji: "" }).success).toBe(true);
    expect(areaInputSchema.safeParse({ name: "Career", emoji: "💼💰" }).success).toBe(false);
    expect(areaInputSchema.safeParse({ name: "   ", emoji: "" }).success).toBe(false);
    expect(areaInputSchema.safeParse({ name: "x".repeat(31), emoji: "" }).success).toBe(false);
  });
});
