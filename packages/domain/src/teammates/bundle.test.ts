import { describe, expect, it } from "vitest";
import { teammateProfileSchema } from "./management";
import { BUNDLE_FORMAT, BUNDLE_VERSION, teammateBundleSchema } from "./bundle";

const minimal = {
  format: BUNDLE_FORMAT,
  version: BUNDLE_VERSION,
  teammate: { name: "Iris", role: "research assistant" },
};

describe("teammateBundleSchema", () => {
  it("fills in defaults for a minimal file", () => {
    const bundle = teammateBundleSchema.parse(minimal);
    expect(bundle.teammate.autonomy).toBe("risky");
    expect(bundle.skills).toEqual([]);
    expect(bundle.lessons).toEqual([]);
  });

  it("keeps the check-in's mark", () => {
    const routine = { prompt: "Look around", cron: "0 9 * * *", quiet: true };
    const routines = (bundle: unknown) =>
      teammateBundleSchema.parse(bundle).routines.map((entry) => [entry.title, entry.checkIn]);
    // Renamed, it's still the check-in, and a same-named routine isn't.
    expect(
      routines({
        ...minimal,
        routines: [
          { ...routine, title: "Daily check-in", checkIn: false },
          { ...routine, title: "Morning look", checkIn: true },
        ],
      }),
    ).toEqual([
      ["Daily check-in", false],
      ["Morning look", true],
    ]);
  });

  it("explains files it can't read", () => {
    const wrongFormat = teammateBundleSchema.safeParse({ ...minimal, format: "other" });
    expect(wrongFormat.error?.issues[0]?.message).toBe("This isn't an open-bot teammate file.");
    const newer = teammateBundleSchema.safeParse({ ...minimal, version: 2 });
    expect(newer.error?.issues[0]?.message).toMatch(/newer open-bot/);
  });

  it("accepts only a teammate the profile form could save", () => {
    const profile = { ...minimal.teammate, instructions: "", color: "#123456", autonomy: "full" };
    for (const emoji of ["🦊", "👩🏽‍💻", "👨‍👩‍👧‍👦", ""]) {
      const bundle = teammateBundleSchema.parse({ ...minimal, teammate: { ...profile, emoji } });
      expect(bundle.teammate.emoji).toBe(emoji);
      expect(teammateProfileSchema.safeParse(bundle.teammate).success).toBe(true);
    }
  });

  it("refuses an emoji the profile form would", () => {
    const profile = { ...minimal.teammate, instructions: "", color: "#123456", autonomy: "full" };
    for (const emoji of ["🤖✨", "AB", "x".repeat(65)]) {
      const bundle = { ...minimal, teammate: { ...profile, emoji } };
      expect(teammateBundleSchema.safeParse(bundle).success, emoji).toBe(false);
    }
  });

  it("refuses bad parts", () => {
    expect(
      teammateBundleSchema.safeParse({
        ...minimal,
        skills: [{ name: "Not A Name", description: "x", instructions: "y" }],
      }).success,
    ).toBe(false);
    expect(
      teammateBundleSchema.safeParse({
        ...minimal,
        watches: [{ title: "t", prompt: "p", url: "https://x.y", intervalMinutes: 1 }],
      }).success,
    ).toBe(false);
  });
});
