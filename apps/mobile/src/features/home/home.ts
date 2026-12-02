import type { ActivityItem, TeammateSummary, BriefingItem, ChatSummary, Home } from "@open-bot/api";
import { plural } from "@open-bot/chat-core";
import { type Area, type AreaGroup, groupByArea, teammateStatus } from "@open-bot/domain";
import { conversationWith } from "../chat/chats";

/** How many recent turns from groups and automations Home shows. */
export const RECENT = 4;

/**
 * The line under the greeting: what's going on, in a few words. While the computer is offline
 * nobody is working, so it never says they are (the notice under it says why).
 */
export function statusLine(
  home: Home,
  teammates: TeammateSummary[],
  computerOffline = false,
  approvals = home.pendingApprovals,
  /** Chats with messages the phone couldn't send, each a card of its own under it. */
  refusedChats = 0,
): string {
  // What you can act on in the app, the same things the section under it lists one by one.
  const needs = approvals + home.takeoverRequests.length + refusedChats;
  if (needs > 0) return `${plural(needs, "thing")} ${needs === 1 ? "needs" : "need"} you.`;
  if (computerOffline) return "Nothing needs you. Work picks up when the computer is back.";
  const working = teammates.filter((teammate) => teammateStatus(teammate).activity === "working");
  if (working.length === 1) return `${working[0]!.name} is working on something.`;
  if (working.length > 1) return `${plural(working.length, "teammate")} are working right now.`;
  return "All quiet. Your teammates are ready when you are.";
}

/**
 * The briefing, one group per teammate in the order they first appear, newest first but what
 * failed before what went fine; and how many went fine and how many failed.
 */
export function briefingGroups(items: BriefingItem[]): {
  groups: [teammateId: string, items: BriefingItem[]][];
  done: number;
  failed: number;
} {
  const byTeammate = new Map<string, BriefingItem[]>();
  const ordered = [...items].sort(
    (a, b) => Number(b.status === "failed") - Number(a.status === "failed"),
  );
  for (const item of ordered)
    byTeammate.set(item.teammateId, [...(byTeammate.get(item.teammateId) ?? []), item]);
  const failed = items.filter((item) => item.status === "failed").length;
  return { groups: [...byTeammate.entries()], done: items.length - failed, failed };
}

/** Who needs you first, then who's working, then everyone by their latest conversation. */
export function rankTeammates(
  teammates: TeammateSummary[],
  chats: ChatSummary[],
): TeammateSummary[] {
  const rank = { waiting: 0, working: 1, paused: 1, queued: 2, idle: 3 } as const;
  const activity = (teammate: TeammateSummary) => teammateStatus(teammate).activity;
  const at = (teammate: TeammateSummary) => conversationWith(teammate, chats)?.lastActivityAt ?? "";
  return [...teammates].sort(
    (a, b) => rank[activity(a)] - rank[activity(b)] || at(b).localeCompare(at(a)),
  );
}

/**
 * The roster by area: teammates in no area first, then each area that has someone in it, each
 * ranked like the whole roster. Empty areas stay off Home; a teammate's profile lists them all.
 */
export function teammateSections(
  teammates: TeammateSummary[],
  areas: readonly Area[],
  chats: ChatSummary[],
): { loose: TeammateSummary[]; areas: AreaGroup<TeammateSummary>[] } {
  const ranked = rankTeammates(teammates, chats);
  const groups = groupByArea(ranked, areas);
  // In rank order, as the roster was before areas, rather than the lead first.
  const loose = new Set(groups.loose);
  return {
    loose: ranked.filter((teammate) => loose.has(teammate)),
    areas: groups.areas.filter((group) => group.teammates.length > 0),
  };
}

/** Conversations already show on the roster; include automation and email work here. */
export function elsewhere(activity: ActivityItem[]): ActivityItem[] {
  return activity
    .filter(
      (item) =>
        item.chatKind !== "direct" || item.automationTitle !== null || item.trigger === "email",
    )
    .slice(0, RECENT);
}

/** Where a turn happened: the group's name, or what kind of automation started it. */
export function activityPlace(item: ActivityItem): string | null {
  if (item.automationTitle) return item.automationTitle;
  if (item.chatKind === "group") return item.chatTitle;
  switch (item.trigger) {
    case "schedule":
      return "Scheduled";
    case "watch":
      return "Page changed";
    case "webhook":
      return "Webhook";
    case "email":
      return "Email";
    case "gmail":
      return "New mail";
    case "calendar":
      return "Event coming up";
    default:
      return null;
  }
}
