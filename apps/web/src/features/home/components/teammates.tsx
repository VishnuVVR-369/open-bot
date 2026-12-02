"use client";

import { groupByArea, TEAMMATE_COLORS, TEAMMATE_TEMPLATES } from "@open-bot/domain";
import { ArrowRight, LayoutGrid, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TeammateAvatar } from "@/components/teammate-avatar";
import { Button } from "@/components/ui/button";
import { useAppState } from "@/features/app-shell";
import { AreaDialog } from "@/features/teammates";
import { isComputerOnline, teammateStatus } from "@/lib/status";
import type { TeammateSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { AreaBoard } from "./area-board";

/**
 * Your teammates. With areas, a card per area says how each part of your life is going, on every
 * screen. The rest only show where the sidebar doesn't list them, or to help you create the first.
 */
export function Teammates() {
  const { data: state } = useAppState();
  const teammates = state?.teammates ?? [];
  const areas = state?.areas ?? [];
  const online = isComputerOnline(state);
  const groups = groupByArea(teammates, areas);
  const [adding, setAdding] = useState(false);
  return (
    <section
      className={cn(
        "flex flex-col gap-3",
        teammates.length > 0 && areas.length === 0 && "lg:hidden",
      )}
      aria-label="Teammates"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-heading text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          Teammates
        </h2>
        {teammates.length > 0 && (
          <span className="flex items-center gap-1">
            {areas.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
                <LayoutGrid />
                New area
              </Button>
            )}
            <Button variant="ghost" size="sm" asChild>
              <Link href="/teammates/new">
                <Plus />
                New teammate
              </Link>
            </Button>
          </span>
        )}
      </div>
      {teammates.length === 0 ? (
        <Link
          href="/teammates/new"
          className="group flex flex-col gap-4 rounded-2xl border border-dashed bg-card px-6 py-8 transition-colors hover:border-foreground/30"
        >
          <div className="flex -space-x-2">
            {TEAMMATE_TEMPLATES.slice(0, 3).map((template, index) => (
              <TeammateAvatar
                key={template.id}
                name={template.name}
                emoji={template.emoji}
                color={TEAMMATE_COLORS[index * 2]!}
                size="md"
                className="rounded-[10px] ring-4 ring-card"
              />
            ))}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[16px] font-semibold">Create your first teammate</span>
            <span className="max-w-md text-[14px] text-muted-foreground">
              Give them a job, like research, your inbox or shopping. They work on the shared
              computer while you do other things.
            </span>
          </div>
          <span className="flex items-center gap-1.5 text-[14px] font-medium">
            Get started{" "}
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      ) : (
        <>
          {groups.loose.length > 0 && (
            <div className={cn("grid gap-2 sm:grid-cols-2", areas.length > 0 && "lg:hidden")}>
              {groups.loose.map((teammate) => (
                <TeammateCard key={teammate.id} teammate={teammate} online={online} />
              ))}
            </div>
          )}
          {areas.length > 0 && <AreaBoard groups={groups.areas} areas={areas} online={online} />}
        </>
      )}
      <AreaDialog open={adding} onOpenChange={setAdding} areas={areas} />
    </section>
  );
}

function TeammateCard({ teammate, online }: { teammate: TeammateSummary; online: boolean }) {
  const status = teammateStatus(teammate, online);
  return (
    <Link
      href={teammate.directChatId ? `/chats/${teammate.directChatId}` : `/teammates/${teammate.id}`}
      className="group flex min-w-0 items-center gap-3 rounded-xl bg-card px-3 py-2.5 shadow-raised transition-shadow hover:shadow-float"
      data-testid="teammate-card"
    >
      <TeammateAvatar
        name={teammate.name}
        color={teammate.color}
        emoji={teammate.emoji}
        size="md"
        activity={status.activity}
        className="[--avatar-ring:var(--card)]"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 text-[14px] font-semibold">{teammate.name}</span>
          {/* Their job, where there is room; the line below is only their status. */}
          <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">
            {teammate.role}
          </span>
          {teammate.isLead && (
            <span className="shrink-0 self-center rounded-full bg-subtle px-1.5 py-px text-[11px] font-medium text-muted-foreground">
              Lead
            </span>
          )}
        </span>
        <span
          className={cn(
            "truncate text-[12.5px] text-muted-foreground",
            status.needsYou && "text-attention-ink",
          )}
        >
          {status.label}
        </span>
      </span>
      <ArrowRight className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
    </Link>
  );
}
