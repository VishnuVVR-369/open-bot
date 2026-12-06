import type { TeammateSummary } from "@open-bot/api";
import type { Area } from "@open-bot/domain";
import { describe, expect, it } from "vitest";
import { describeTeam } from "./team";

const AREAS: Area[] = [
  { id: "career", name: "Career", emoji: "💼" },
  { id: "home", name: "Home", emoji: "🏡" },
];

function teammate(name: string, overrides: Partial<TeammateSummary> = {}): TeammateSummary {
  return {
    id: name.toLowerCase(),
    name,
    slug: name.toLowerCase(),
    role: "",
    color: "#888888",
    emoji: "",
    autonomy: "risky",
    isLead: false,
    areaId: null,
    directChatId: null,
    lastActiveAt: null,
    activeRun: null,
    ...overrides,
  };
}

const run = (status: "queued" | "running" | "waiting", waitingFor: "approval" | null = null) => ({
  id: "run",
  chatId: "chat",
  status,
  waitingFor,
});

describe("describeTeam", () => {
  it("says who is on the team and what each one is doing, in plain sentences", () => {
    const team = describeTeam(
      [
        teammate("Ada", { role: "finds and applies to jobs", isLead: true, areaId: "career" }),
        teammate("Bo", {
          role: "Keeps the house running.",
          areaId: "home",
          activeRun: run("running"),
        }),
        teammate("Cy", { role: "pays the bills", activeRun: run("waiting", "approval") }),
        teammate("Di", { activeRun: run("queued") }),
      ],
      AREAS,
      true,
    );
    expect(team.text).toMatchInlineSnapshot(`
      "You have 4 teammates. 1 is working. 1 needs you.
      Ada, the lead (Career): Finds and applies to jobs. Idle.
      Bo (Home): Keeps the house running. Working.
      Cy: Pays the bills. Needs your approval.
      Di. Up next."
    `);
    expect(team.teammates).toEqual([
      expect.objectContaining({ name: "Ada", area: "Career", lead: true, state: "idle" }),
      expect.objectContaining({ name: "Bo", area: "Home", lead: false, state: "working" }),
      expect.objectContaining({ name: "Cy", area: null, state: "waiting" }),
      expect.objectContaining({ name: "Di", job: "", state: "queued" }),
    ]);
    expect(team.computerOnline).toBe(true);
  });

  it("says the work is paused while the computer is offline, except what waits on you", () => {
    const team = describeTeam(
      [
        teammate("Ada", { role: "writes", activeRun: run("running") }),
        teammate("Cy", { role: "pays the bills", activeRun: run("waiting", "approval") }),
      ],
      AREAS,
      false,
    );
    expect(team.text.split("\n")[0]).toBe(
      "You have 2 teammates. 1 needs you. The computer is offline, so their work is paused.",
    );
    expect(team.teammates.map((member) => member.state)).toEqual(["paused", "waiting"]);
    expect(team.computerOnline).toBe(false);
  });

  it("says when there is nobody on the team yet", () => {
    expect(describeTeam([], AREAS, true)).toEqual({
      text: "You have no teammates yet. You can create one in open-bot.",
      teammates: [],
      computerOnline: true,
    });
  });

  it("adds no markup a voice or a chat message would read out", () => {
    const team = describeTeam(
      [
        teammate("Ada", { role: "  drafts weekly notes  ", areaId: "career", isLead: true }),
        teammate("Bo", { activeRun: run("running") }),
      ],
      AREAS,
      true,
    );
    expect(team.text).not.toMatch(/[|*#`_[\]]/);
    expect(team.text).not.toMatch(/^\s*[-+>\d]/m);
    expect(team.text).toContain("Ada, the lead (Career): Drafts weekly notes. Idle.");
  });
});
