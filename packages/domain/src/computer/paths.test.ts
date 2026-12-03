import { describe, expect, it } from "vitest";
import { standingFolder, undeletablePath } from "./paths";

describe("deleting on the computer", () => {
  it("keeps the folders the computer needs and active teammates' workspaces", () => {
    const active = ["iris", "rex"];
    expect(undeletablePath("/home/agent/teammates", active)).not.toBeNull();
    expect(undeletablePath("/home/agent/shared", active)).not.toBeNull();
    expect(undeletablePath("/home/agent/shared/downloads", active)).not.toBeNull();
    expect(undeletablePath("/home/agent/.agents/skills/x", active)).not.toBeNull();
    expect(undeletablePath("/home/agent/teammates/iris", active)).not.toBeNull();
  });

  it("allows files, and the workspaces of teammates who are gone", () => {
    const active = ["iris"];
    expect(undeletablePath("/home/agent/teammates/iris/notes.md", active)).toBeNull();
    expect(undeletablePath("/home/agent/teammates/old-teammate", active)).toBeNull();
    expect(undeletablePath("/home/agent/shared/report.pdf", active)).toBeNull();
    expect(undeletablePath("/home/agent/.agentsx", active)).toBeNull();
  });
});

describe("folders that belong on the computer", () => {
  it("are the system folders and active teammates' workspaces, not what's inside them", () => {
    const active = ["iris"];
    expect(standingFolder("/home/agent/shared/uploads", active)).toBe(true);
    expect(standingFolder("/home/agent/teammates/iris", active)).toBe(true);
    expect(standingFolder("/home/agent/teammates/old-teammate", active)).toBe(false);
    expect(standingFolder("/home/agent/teammates/iris/project", active)).toBe(false);
    expect(standingFolder("/home/agent/shared/gone", active)).toBe(false);
    expect(standingFolder("/home/agent/.agents/skills", active)).toBe(false);
  });
});
