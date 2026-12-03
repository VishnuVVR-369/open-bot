import { z } from "zod";
import { inOrder } from "../lists/order";
import { lastGlyph } from "./profile";
import { type ActiveRunFacts, teammateStatus } from "./status";

/**
 * Areas of life (Career, Finance, Health): how you group your teammates. An area only organizes
 * the lists on the web and the phone; it changes nothing about what a teammate may do. Each
 * teammate is in one area at most, and one in none shows above the areas.
 */

/** The most areas you can have. More than this stops being a grouping. */
export const MAX_AREAS = 20;

export const areaInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Give the area a name.")
    .max(30, "Keep the area's name under 30 characters."),
  // One whole character, as a teammate's emoji is, or none.
  emoji: z
    .string()
    .trim()
    .max(64, "Pick a single emoji.")
    .refine((emoji) => emoji === "" || lastGlyph(emoji) === emoji, "Pick a single emoji."),
});
export type AreaInput = z.infer<typeof areaInputSchema>;

/** An area, in the order you put them in. */
export const areaSchema = z.object({
  id: z.string(),
  name: z.string(),
  emoji: z.string(),
});
export type Area = z.infer<typeof areaSchema>;

/** Areas to start from, offered until you have one with that name. */
export const SUGGESTED_AREAS: readonly AreaInput[] = [
  { name: "Career", emoji: "💼" },
  { name: "Finance", emoji: "💰" },
  { name: "Health", emoji: "🌿" },
  { name: "Home & family", emoji: "🏡" },
  { name: "Learning", emoji: "📚" },
  { name: "Fun", emoji: "🎨" },
];

/** Names compare as people read them: "finance" and " Finance" are the same area. */
export function sameAreaName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/** The suggestions you don't have yet. */
export function areaSuggestions(areas: readonly Pick<Area, "name">[]): AreaInput[] {
  return SUGGESTED_AREAS.filter(
    (suggestion) => !areas.some((area) => sameAreaName(area.name, suggestion.name)),
  );
}

interface Groupable {
  areaId?: string | null;
}

export interface AreaGroup<T> {
  area: Area;
  teammates: T[];
}

export interface TeammateGroups<T> {
  /** Teammates in no area: they show above the areas, as one list did before. */
  loose: T[];
  /** Every area in order, the empty ones too, so you can still see them and add to them. */
  areas: AreaGroup<T>[];
}

/**
 * Your teammates by area, keeping their order inside each. A teammate whose area is gone (deleted
 * on another device a moment ago) counts as in none.
 */
export function groupByArea<T extends Groupable>(
  teammates: readonly T[],
  areas: readonly Area[],
): TeammateGroups<T> {
  const known = new Set(areas.map((area) => area.id));
  const loose = teammates.filter((teammate) => !teammate.areaId || !known.has(teammate.areaId));
  return {
    loose,
    areas: areas.map((area) => ({
      area,
      teammates: teammates.filter((teammate) => teammate.areaId === area.id),
    })),
  };
}

/**
 * Your teammates once these are put in this area (none with null) in this order, as the server
 * does it (`teammates.arrange`): grouped again, that area's list reads in the new order.
 */
export function arrangeInArea<T extends { id: string; areaId?: string | null }>(
  teammates: readonly T[],
  areaId: string | null,
  teammateIds: readonly string[],
): T[] {
  const moving = new Set(teammateIds);
  const moved = teammates.map((teammate) =>
    moving.has(teammate.id) ? { ...teammate, areaId } : teammate,
  );
  return inOrder(moved, teammateIds, (teammate) => (teammate.areaId ?? null) === areaId);
}

export interface AreaSummary {
  /** "1 needs you · 2 working", "All quiet", "No teammates yet". */
  label: string;
  /** How many teammates in it wait on you: the summary turns amber. */
  needsYou: number;
  working: number;
}

/**
 * How an area is doing, from its teammates' statuses: who waits on you, then who is working, in
 * the status words used everywhere. While the computer is offline nothing counts as working.
 */
export function areaSummary(
  teammates: readonly { activeRun: ActiveRunFacts | null }[],
  computerOnline = true,
): AreaSummary {
  const statuses = teammates.map((teammate) => teammateStatus(teammate, computerOnline));
  const needsYou = statuses.filter((status) => status.needsYou).length;
  const working = statuses.filter((status) => status.activity === "working").length;
  const paused = statuses.filter((status) => status.activity === "paused").length;
  const parts = [
    needsYou ? `${needsYou} ${needsYou === 1 ? "needs" : "need"} you` : null,
    working ? `${working} working` : null,
    paused ? `${paused} paused` : null,
  ].filter(Boolean);
  const label = parts.length
    ? parts.join(" · ")
    : teammates.length
      ? "All quiet"
      : "No teammates yet";
  return { label, needsYou, working };
}
