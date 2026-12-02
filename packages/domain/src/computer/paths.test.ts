import { describe, expect, it } from "vitest";
import { standingFolder, undeletablePath } from "./paths";

describe("deleting on the computer", () => {
  it("keeps the folders the computer needs and active teammates' workspaces", () => {
    const active = ["iris", "rex"];
    expect(undeletablePath("/home/bot/teammates", active)).not.toBeNull();
    expect(undeletablePath("/home/bot/shared", active)).not.toBeNull();
    expect(undeletablePath("/home/bot/shared/downloads", active)).not.toBeNull();
    expect(undeletablePath("/home/bot/.agents/skills/x", active)).not.toBeNull();
    expect(undeletablePath("/home/bot/teammates/iris", active)).not.toBeNull();
  });

  it("allows files, and the workspaces of teammates who are gone", () => {
    const active = ["iris"];
    expect(undeletablePath("/home/bot/teammates/iris/notes.md", active)).toBeNull();
    expect(undeletablePath("/home/bot/teammates/old-teammate", active)).toBeNull();
    expect(undeletablePath("/home/bot/shared/report.pdf", active)).toBeNull();
    expect(undeletablePath("/home/bot/.agentsx", active)).toBeNull();
  });
});

describe("folders that belong on the computer", () => {
  it("are the system folders and active teammates' workspaces, not what's inside them", () => {
    const active = ["iris"];
    expect(standingFolder("/home/bot/shared/uploads", active)).toBe(true);
    expect(standingFolder("/home/bot/teammates/iris", active)).toBe(true);
    expect(standingFolder("/home/bot/teammates/old-teammate", active)).toBe(false);
    expect(standingFolder("/home/bot/teammates/iris/project", active)).toBe(false);
    expect(standingFolder("/home/bot/shared/gone", active)).toBe(false);
    expect(standingFolder("/home/bot/.agents/skills", active)).toBe(false);
  });
});
