import { describe, expect, it, vi } from "vitest";
import { saveTeammate } from "./save";

const ok = () => vi.fn(async () => null);
const refused = (error: string) => vi.fn(async () => error);

describe("saving a teammate's form", () => {
  it("saves the profile alone, and says it applies from the next message", async () => {
    expect(await saveTeammate("Scout", { profile: ok() })).toEqual({
      tone: "success",
      title: "Saved",
      description: "Scout uses the new settings from the next message.",
      profileSaved: true,
      moved: true,
    });
  });

  it("moves it alone without saying the settings changed", async () => {
    const outcome = await saveTeammate("Scout", { area: ok() });
    expect(outcome).toMatchObject({ tone: "success", title: "Saved", profileSaved: false });
    expect(outcome.description).toBeUndefined();
  });

  it("leaves the area alone when the profile is refused", async () => {
    const area = ok();
    expect(
      await saveTeammate("Scout", { profile: refused("Someone changed it meanwhile."), area }),
    ).toMatchObject({ tone: "error", title: "Someone changed it meanwhile.", profileSaved: false });
    expect(area).not.toHaveBeenCalled();
  });

  it("says the profile was saved when only the move is refused", async () => {
    expect(
      await saveTeammate("Scout", { profile: ok(), area: refused("That area no longer exists.") }),
    ).toEqual({
      tone: "warning",
      title: "Saved, but Scout is still in the same area",
      description: "That area no longer exists.",
      profileSaved: true,
      moved: false,
    });
  });

  it("says why a move alone was refused", async () => {
    expect(
      await saveTeammate("Scout", { area: refused("That area no longer exists.") }),
    ).toMatchObject({ tone: "error", title: "Couldn't move Scout", profileSaved: false });
  });
});
