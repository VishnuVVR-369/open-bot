import type { TeammateSummary } from "@open-bot/api";
import type { WorkerStatus } from "@open-bot/api/worker";
import type { Area } from "@open-bot/domain";
import { describe, expect, it } from "vitest";
import { computerState, describeTeam, findTeammate, teamOf } from "./team";
import { ToolRefusal } from "./tool";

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

const run = (
  status: "queued" | "running" | "waiting",
  waitingFor: "approval" | "takeover" | null = null,
) => ({ id: "run", chatId: "chat", status, waitingFor });

/** The worker's status, as far as the computer goes. */
function status(online: boolean, sleeps: boolean): WorkerStatus {
  return {
    computer: {
      online,
      health: null,
      lifecycle: sleeps
        ? {
            enabled: true,
            phase: "idle",
            error: null,
            demand: [],
            changedAt: "2026-12-06T08:00:00Z",
          }
        : null,
    },
  } as unknown as WorkerStatus;
}

const NONE = new Set<string>();

describe("computerState", () => {
  it("is asleep, not offline, when the computer sleeps while idle and wakes for work", () => {
    expect(computerState(status(true, true))).toBe("online");
    expect(computerState(status(false, true))).toBe("asleep");
    expect(computerState(status(false, false))).toBe("offline");
    expect(computerState(null)).toBe("offline");
  });

  it("is offline when the computer failed to wake or should be awake but can't be reached", () => {
    const failed = status(false, true);
    failed.computer.lifecycle = { ...failed.computer.lifecycle!, error: "botd didn't start" };
    expect(computerState(failed)).toBe("offline");
    const unreachable = status(false, true);
    unreachable.computer.lifecycle = { ...unreachable.computer.lifecycle!, phase: "awake" };
    expect(computerState(unreachable)).toBe("offline");
  });
});

describe("teamOf and describeTeam", () => {
  it("says who is on the team and what each one is doing, in plain sentences", () => {
    const team = teamOf(
      [
        teammate("Ada", { role: "finds and applies to jobs", isLead: true, areaId: "career" }),
        teammate("Bo", {
          role: "Keeps the house running.",
          areaId: "home",
          activeRun: run("running"),
        }),
        teammate("Cy", { role: "pays the bills", activeRun: run("waiting", "approval") }),
        teammate("Di", { activeRun: run("queued") }),
        teammate("Ed", { role: "browses", activeRun: run("waiting", "takeover") }),
        teammate("Fay", { role: "shops", activeRun: run("waiting", "takeover") }),
      ],
      AREAS,
      "online",
      new Set(["fay"]),
    );
    expect(describeTeam(team)).toMatchInlineSnapshot(`
      "You have 6 teammates. 2 are working. 2 need you.
      Ada, the lead (Career): Finds and applies to jobs. Idle.
      Bo (Home): Keeps the house running. Working.
      Cy: Pays the bills. Needs your approval.
      Di. Up next.
      Ed: Browses. Needs you to take over.
      Fay: Shops. You have taken over their screen."
    `);
    expect(team.teammates).toEqual([
      expect.objectContaining({
        id: "ada",
        name: "Ada",
        area: "Career",
        lead: true,
        state: "idle",
      }),
      expect.objectContaining({ name: "Bo", area: "Home", lead: false, state: "working" }),
      expect.objectContaining({ name: "Cy", area: null, state: "needs_approval" }),
      expect.objectContaining({ name: "Di", job: "", state: "up_next" }),
      expect.objectContaining({ name: "Ed", state: "needs_takeover" }),
      expect.objectContaining({ name: "Fay", state: "taken_over" }),
    ]);
    expect(team.computer).toBe("online");
  });

  // The owner's dot said "All six are paused, and their shared computer is offline" about a team
  // with nothing to do and a computer asleep between runs.
  it("calls a team with nothing to do idle while the computer sleeps between runs", () => {
    const team = teamOf(
      [teammate("Ada", { isLead: true }), teammate("Bo")],
      AREAS,
      computerState(status(false, true)),
      NONE,
    );
    expect(team.computer).toBe("asleep");
    expect(team.teammates.map((member) => member.state)).toEqual(["idle", "idle"]);
    expect(describeTeam(team)).toBe("You have 2 teammates.\nAda, the lead. Idle.\nBo. Idle.");
  });

  it("pauses only work in progress while the computer is offline, and never what waits on you", () => {
    const team = teamOf(
      [
        teammate("Ada", { role: "writes", activeRun: run("running") }),
        teammate("Bo", { activeRun: run("queued") }),
        teammate("Cy", { role: "pays the bills", activeRun: run("waiting", "approval") }),
        teammate("Di"),
      ],
      AREAS,
      "offline",
      NONE,
    );
    expect(team.teammates.map((member) => member.state)).toEqual([
      "paused",
      "paused",
      "needs_approval",
      "idle",
    ]);
    expect(describeTeam(team).split("\n")[0]).toBe(
      "You have 4 teammates. 1 needs you. The computer is offline, so 2 teammates' work is paused until it is back.",
    );
    expect(describeTeam(team)).toContain("Ada: Writes. Paused while the computer is offline.");

    const quiet = teamOf([teammate("Di")], AREAS, "offline", NONE);
    expect(describeTeam(quiet).split("\n")[0]).toBe(
      "You have 1 teammate. The computer is offline, so new work waits until it is back.",
    );
  });

  it("says when there is nobody on the team yet", () => {
    const team = teamOf([], AREAS, "online", NONE);
    expect(describeTeam(team)).toBe("You have no teammates yet. You can create one in open-bot.");
    expect(team).toEqual({ teammates: [], computer: "online" });
  });

  it("adds no markup a voice or a chat message would read out", () => {
    const text = describeTeam(
      teamOf(
        [
          teammate("Ada", { role: "  drafts weekly notes  ", areaId: "career", isLead: true }),
          teammate("Bo", { activeRun: run("running") }),
        ],
        AREAS,
        "online",
        NONE,
      ),
    );
    expect(text).not.toMatch(/[|*#`_[\]]/);
    expect(text).not.toMatch(/^\s*[-+>\d]/m);
    expect(text).toContain("Ada, the lead (Career): Drafts weekly notes. Idle.");
  });
});

describe("findTeammate", () => {
  const team = [teammate("Scout"), teammate("Forge"), { ...teammate("Iris"), id: "id-iris" }];

  it("finds a teammate by its id or its name, in any case, with or without an @", () => {
    expect(findTeammate(team, "id-iris").name).toBe("Iris");
    expect(findTeammate(team, "scout").name).toBe("Scout");
    expect(findTeammate(team, " FORGE ").name).toBe("Forge");
    expect(findTeammate(team, "@Iris").name).toBe("Iris");
  });

  it("refuses a name nobody has, saying who is on the team", () => {
    expect(() => findTeammate(team, "Atlas")).toThrow(ToolRefusal);
    expect(() => findTeammate(team, "Atlas")).toThrow(
      'There is no teammate called "Atlas". The teammates are Scout, Forge and Iris.',
    );
    expect(() => findTeammate([], "Atlas")).toThrow("The owner has no teammates yet.");
  });

  it("asks for an id when two teammates share the name", () => {
    const twins = [
      { id: "a1", name: "Sage" },
      { id: "a2", name: "sage" },
    ];
    expect(() => findTeammate(twins, "Sage")).toThrow(
      "2 teammates are called Sage. Ask again with one of their ids: a1 and a2.",
    );
  });
});
