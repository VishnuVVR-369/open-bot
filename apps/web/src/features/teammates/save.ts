/** What a step answered: null when it worked, or what went wrong. */
type Step = () => Promise<string | null>;

export interface SaveOutcome {
  tone: "success" | "warning" | "error";
  title: string;
  description?: string;
  /** The profile was written; the page reloads it. */
  profileSaved: boolean;
  /** The teammate is in the area you picked now. */
  moved: boolean;
}

/**
 * Saves a teammate's form: its profile, then its area, each only when it changed. The area is
 * saved apart from the profile (it has no revision), so a profile refused leaves the area as it
 * was, and an area refused after the profile was saved says the profile was.
 */
export async function saveTeammate(
  name: string,
  { profile, area }: { profile?: Step; area?: Step },
): Promise<SaveOutcome> {
  const profileError = profile ? await profile() : null;
  if (profileError)
    return { tone: "error", title: profileError, profileSaved: false, moved: false };
  const areaError = area ? await area() : null;
  const profileSaved = Boolean(profile);
  if (areaError)
    return profileSaved
      ? {
          tone: "warning",
          title: `Saved, but ${name} is still in the same area`,
          description: areaError,
          profileSaved,
          moved: false,
        }
      : {
          tone: "error",
          title: `Couldn't move ${name}`,
          description: areaError,
          profileSaved,
          moved: false,
        };
  return {
    tone: "success",
    title: "Saved",
    // Moving it to another area changes only where it's listed.
    description: profileSaved ? `${name} uses the new settings from the next message.` : undefined,
    profileSaved,
    moved: true,
  };
}
