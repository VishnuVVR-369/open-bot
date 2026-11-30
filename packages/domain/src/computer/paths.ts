/** Paths inside the shared computer. */
export const COMPUTER_PATHS = {
  teammatesRoot: "/home/bot/bots",
  shared: "/home/bot/shared",
  downloads: "/home/bot/shared/downloads",
  codexHome: "/home/bot/.codex",
  workspace: (slug: string) => `/home/bot/bots/${slug}`,
} as const;

/** The folders that keep the computer working, which always belong there. */
const SYSTEM_FOLDERS: readonly string[] = [
  "/home/bot",
  COMPUTER_PATHS.teammatesRoot,
  COMPUTER_PATHS.shared,
  COMPUTER_PATHS.downloads,
  `${COMPUTER_PATHS.shared}/uploads`,
];

/** Whether `path` is `folder` or inside it. */
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

function activeWorkspace(path: string, activeTeammateSlugs: Iterable<string>): boolean {
  const workspace = /^\/home\/bot\/bots\/([^/]+)$/.exec(path);
  return !!workspace && new Set(activeTeammateSlugs).has(workspace[1]!);
}

/**
 * Why a path on the computer can't be deleted, or null when it can: the folders that keep the
 * computer working, and the workspaces of teammates who aren't archived.
 */
export function undeletablePath(
  path: string,
  activeTeammateSlugs: Iterable<string>,
): string | null {
  if (SYSTEM_FOLDERS.includes(path) || within(path, "/home/bot/.agents"))
    return "That folder is part of how the computer works.";
  if (activeWorkspace(path, activeTeammateSlugs))
    return "That's a teammate's workspace. Archive them first.";
  return null;
}

/**
 * Whether a folder belongs on the computer even before anything is saved in it: a system folder,
 * or an active teammate's workspace (made at their first run). Adding a file to one that isn't
 * there yet makes it; any other missing folder was removed, and stays removed.
 */
export function standingFolder(path: string, activeTeammateSlugs: Iterable<string>): boolean {
  return SYSTEM_FOLDERS.includes(path) || activeWorkspace(path, activeTeammateSlugs);
}
