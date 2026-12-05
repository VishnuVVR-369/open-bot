import "server-only";
import type { TeammateSummary } from "@open-bot/api";
import { type Area, teammateStatus, type TeammateActivity } from "@open-bot/domain";

/** One teammate as `list_teammates` gives it to ChatGPT. */
export interface TeamMember {
  name: string;
  /** The area of life it's grouped under, or null for none. */
  area: string | null;
  /** What it does: the teammate's role. */
  job: string;
  /** Whether it is the lead, who answers group chats when nobody is mentioned. */
  lead: boolean;
  /** What it is up to, as its avatar's light shows it. */
  state: TeammateActivity;
  /** The same in words, as every open-bot surface says it: "Working", "Needs your approval". */
  status: string;
}

export interface TeamDescription {
  /** Plain sentences that read well aloud and in a chat message: no tables, no markdown. */
  text: string;
  teammates: TeamMember[];
  computerOnline: boolean;
}

/** Your teammates, in your order, for ChatGPT: as text to say, and as structured content. */
export function describeTeam(
  team: readonly TeammateSummary[],
  areas: readonly Area[],
  computerOnline: boolean,
): TeamDescription {
  const teammates = team.map((teammate): TeamMember => {
    const status = teammateStatus(teammate, computerOnline);
    return {
      name: teammate.name,
      area: areas.find((area) => area.id === teammate.areaId)?.name ?? null,
      job: teammate.role.trim(),
      lead: teammate.isLead,
      state: status.activity,
      status: status.label,
    };
  });
  if (!teammates.length)
    return {
      text: "You have no teammates yet. You can create one in open-bot.",
      teammates,
      computerOnline,
    };
  const working = teammates.filter((member) => member.state === "working").length;
  const waiting = teammates.filter((member) => member.state === "waiting").length;
  const summary = [
    `You have ${count(teammates.length, "teammate")}.`,
    working ? `${working} ${working === 1 ? "is" : "are"} working.` : "",
    waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you.` : "",
    computerOnline ? "" : "The computer is offline, so their work is paused.",
  ].filter(Boolean);
  const lines = teammates.map((member) => {
    const who = [
      member.name,
      member.lead ? ", the lead" : "",
      member.area ? ` (${member.area})` : "",
    ];
    const job = member.job ? `: ${sentence(member.job)}` : ".";
    return `${who.join("")}${job} ${member.status}.`;
  });
  return { text: [summary.join(" "), ...lines].join("\n"), teammates, computerOnline };
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** A role as a sentence: capitalized, ending in one full stop. */
function sentence(text: string) {
  const trimmed = text.replace(/[.\s]+$/, "");
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
}
