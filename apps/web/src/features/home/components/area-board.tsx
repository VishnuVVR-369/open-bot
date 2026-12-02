"use client";

import { type Area, type AreaGroup, areaSummary } from "@open-bot/domain";
import { Plus } from "lucide-react";
import Link from "next/link";
import { TeammateAvatar } from "@/components/teammate-avatar";
import { AreaMenu } from "@/features/teammates";
import { teammateStatus } from "@/lib/status";
import type { TeammateSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * One card per area of life: who is in it and how that part of your life is going. A card with
 * someone waiting on you gets an amber edge.
 */
export function AreaBoard({
  groups,
  areas,
  online,
}: {
  groups: AreaGroup<TeammateSummary>[];
  areas: Area[];
  online: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="area-board">
      {groups.map(({ area, teammates }) => {
        const summary = areaSummary(teammates, online);
        return (
          <section
            key={area.id}
            aria-label={area.name}
            className={cn(
              "flex flex-col gap-1 rounded-2xl bg-card p-2 shadow-raised",
              summary.needsYou > 0 && "ring-1 ring-attention/60",
            )}
            data-testid="area-card"
          >
            <div className="flex items-center gap-2.5 px-2 pt-1.5 pb-1">
              {area.emoji && (
                // As wide as the faces below it, so the names line up.
                <span className="w-7 shrink-0 text-center text-[18px] leading-none" aria-hidden>
                  {area.emoji}
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <h3 className="truncate text-[14.5px] font-semibold">{area.name}</h3>
                <span
                  className={cn(
                    "truncate text-[12.5px] text-muted-foreground",
                    summary.needsYou > 0 && "text-attention-ink",
                  )}
                >
                  {summary.label}
                </span>
              </span>
              <AreaMenu area={area} areas={areas} members={teammates.length} />
            </div>
            {teammates.map((teammate) => (
              <MemberRow key={teammate.id} teammate={teammate} online={online} />
            ))}
            <Link
              href={`/teammates/new?area=${area.id}`}
              className="flex h-9 items-center gap-2 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Plus className="size-4" />
              {teammates.length ? "Add a teammate" : `Add the first teammate to ${area.name}`}
            </Link>
          </section>
        );
      })}
    </div>
  );
}

function MemberRow({ teammate, online }: { teammate: TeammateSummary; online: boolean }) {
  const status = teammateStatus(teammate, online);
  return (
    <Link
      href={teammate.directChatId ? `/chats/${teammate.directChatId}` : `/teammates/${teammate.id}`}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted"
      data-testid="teammate-card"
    >
      <TeammateAvatar
        name={teammate.name}
        color={teammate.color}
        emoji={teammate.emoji}
        size="sm"
        activity={status.activity}
        className="[--avatar-ring:var(--card)]"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 text-[13.5px] font-medium">{teammate.name}</span>
          <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">
            {teammate.role}
          </span>
        </span>
        <span
          className={cn(
            "truncate text-[12px] text-muted-foreground",
            status.needsYou && "text-attention-ink",
          )}
        >
          {status.label}
        </span>
      </span>
    </Link>
  );
}
