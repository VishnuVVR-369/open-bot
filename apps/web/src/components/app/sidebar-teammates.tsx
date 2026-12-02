"use client";

import { type Area, areaSummary, groupByArea } from "@open-bot/domain";
import { ChevronDown, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TeammateAvatar } from "@/components/teammate-avatar";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AreaDialog, AreaMenu, useAreaActions, useFoldedAreas } from "@/features/teammates";
import { teammateStatus } from "@/lib/status";
import type { ChatSummary, TeammateSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What a dragged teammate row carries: its id, under a type only these lists accept. */
const DRAG_TYPE = "application/x-open-bot-teammate";

interface Where {
  pathname: string;
  currentChat: ChatSummary | undefined;
  computerOnline: boolean;
  onNavigate?: () => void;
}

/**
 * Your teammates in the sidebar: those in no area on top (the lead first), then each area as a
 * section you can fold. A folded area still shows who is in it and whether one needs you. Drag a
 * teammate onto another section to move it there.
 */
export function SidebarTeammates({
  teammates,
  areas,
  ...where
}: { teammates: TeammateSummary[]; areas: Area[] } & Where) {
  const groups = groupByArea(teammates, areas);
  const [folded, toggle] = useFoldedAreas(areas);
  const [adding, setAdding] = useState(false);
  const actions = useAreaActions();
  // While a teammate is being dragged: where it came from, so dropping it back changes nothing.
  const [dragging, setDragging] = useState<{ id: string; from: string | null } | null>(null);
  const drop = (areaId: string | null) => {
    if (!dragging || dragging.from === areaId) return;
    void actions.setArea(dragging.id, areaId);
  };
  const row = (teammate: TeammateSummary) => (
    <TeammateRow
      key={teammate.id}
      teammate={teammate}
      onDrag={(start) =>
        setDragging(start ? { id: teammate.id, from: teammate.areaId ?? null } : null)
      }
      {...where}
    />
  );
  return (
    <>
      {areas.length > 0 ? (
        <DropZone areaId={null} dragging={dragging} onDrop={drop}>
          {groups.loose.map(row)}
          {groups.loose.length === 0 && dragging?.from && (
            // Nobody is outside an area: a place to drop one taken out of its area.
            <p className="flex h-9 items-center rounded-lg border border-dashed border-sidebar-border px-2.5 text-[12.5px] text-muted-foreground">
              Drop here for no area
            </p>
          )}
        </DropZone>
      ) : (
        groups.loose.map(row)
      )}
      {groups.areas.map(({ area, teammates: members }) => {
        const open = !folded.has(area.id);
        // Folded, it still shows the teammate you're on, so the sidebar always says where you are.
        const shown = open ? members : members.filter((member) => isCurrent(member, where));
        const summary = areaSummary(members, where.computerOnline);
        return (
          <DropZone
            key={area.id}
            areaId={area.id}
            dragging={dragging}
            onDrop={drop}
            className="mt-1.5"
          >
            <section aria-label={area.name} data-testid={`sidebar-area-${area.name}`}>
              <div className="group/area flex h-8 items-center gap-0.5 rounded-lg pr-1 text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(area.id)}
                  title={summary.label}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg pl-1.5 text-left text-[12.5px] font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ChevronDown
                    className={cn(
                      "size-3.5 shrink-0 opacity-60 transition-transform",
                      !open && "-rotate-90",
                    )}
                    strokeWidth={2}
                  />
                  {area.emoji && (
                    <span className="w-4 shrink-0 text-center text-[13px] leading-none" aria-hidden>
                      {area.emoji}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate">{area.name}</span>
                  {open ? (
                    <span className="pr-1 text-[11.5px] text-muted-foreground/70 tabular-nums group-hover/area:hidden group-has-[:focus-visible]/area:hidden pointer-coarse:hidden">
                      {members.length || null}
                    </span>
                  ) : (
                    // The row shown under it isn't a face too.
                    <FoldedFaces
                      members={members.filter((member) => !shown.includes(member))}
                      needsYou={summary.needsYou > 0}
                    />
                  )}
                </button>
                <span className="hidden items-center group-hover/area:flex group-has-[:focus-visible]/area:flex has-data-[state=open]:flex pointer-coarse:flex">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon-xs" asChild>
                        <Link
                          href={`/teammates/new?area=${area.id}`}
                          onClick={where.onNavigate}
                          aria-label={`New teammate in ${area.name}`}
                        >
                          <Plus />
                        </Link>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="right">New teammate in {area.name}</TooltipContent>
                  </Tooltip>
                  <AreaMenu area={area} areas={areas} members={members.length} />
                </span>
              </div>
              {(open || shown.length > 0) && (
                <div className="flex flex-col gap-0.5">
                  {shown.map(row)}
                  {open && members.length === 0 && (
                    <p className="py-1 pr-2 pl-7 text-[12.5px] text-muted-foreground">
                      Drag a teammate here, or{" "}
                      <Link
                        href={`/teammates/new?area=${area.id}`}
                        onClick={where.onNavigate}
                        className="underline-offset-2 hover:text-foreground hover:underline"
                      >
                        add one
                      </Link>
                      .
                    </p>
                  )}
                </div>
              )}
            </section>
          </DropZone>
        );
      })}
      {(areas.length > 0 || teammates.length >= 2) && (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-lg pl-1.5 text-left text-[12.5px] text-muted-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            areas.length > 0 && "mt-1.5",
          )}
          data-testid="new-area"
        >
          <Plus className="size-3.5 shrink-0" strokeWidth={2} />
          {areas.length > 0 ? "New area" : "Group teammates into areas"}
        </button>
      )}
      <AreaDialog open={adding} onOpenChange={setAdding} areas={areas} />
    </>
  );
}

/** Up to three faces of a folded area, and an amber dot when one of them needs you. */
function FoldedFaces({ members, needsYou }: { members: TeammateSummary[]; needsYou: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 pr-1">
      <span className="flex -space-x-1">
        {members.slice(0, 3).map((member) => (
          <TeammateAvatar
            key={member.id}
            name={member.name}
            color={member.color}
            emoji={member.emoji}
            size="xs"
            className="ring-2 ring-sidebar"
          />
        ))}
      </span>
      {members.length > 3 && (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          +{members.length - 3}
        </span>
      )}
      {needsYou && (
        <span className="size-2 rounded-full bg-attention" role="img" aria-label="Needs you" />
      )}
    </span>
  );
}

/** A list a dragged teammate can be dropped on: an area, or none (`areaId` null). */
function DropZone({
  areaId,
  dragging,
  onDrop,
  className,
  children,
}: {
  areaId: string | null;
  dragging: { from: string | null } | null;
  onDrop: (areaId: string | null) => void;
  className?: string;
  children: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  const accepts = dragging !== null && dragging.from !== areaId;
  return (
    <div
      onDragOver={(event) => {
        if (!accepts || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onDrop(areaId);
      }}
      className={cn(
        "flex flex-col gap-0.5 rounded-lg transition-[background-color,box-shadow]",
        accepts && over && "bg-sidebar-accent/60 ring-1 ring-sidebar-border",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Whether you're on this teammate: its page, or a chat of its own. */
function isCurrent(
  teammate: TeammateSummary,
  { pathname, currentChat }: Omit<Where, "computerOnline">,
) {
  return (
    (currentChat?.kind !== "group" && currentChat?.teammateId === teammate.id) ||
    pathname === `/teammates/${teammate.id}`
  );
}

function TeammateRow({
  teammate,
  onDrag,
  pathname,
  currentChat,
  computerOnline,
  onNavigate,
}: { teammate: TeammateSummary; onDrag: (start: boolean) => void } & Where) {
  const href = teammate.directChatId
    ? `/chats/${teammate.directChatId}`
    : `/teammates/${teammate.id}`;
  const active = isCurrent(teammate, { pathname, currentChat });
  const status = teammateStatus(teammate, computerOnline);
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      // The line under the name is status only; their job shows on hover.
      title={`${teammate.name}, ${teammate.role}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, teammate.id);
        event.dataTransfer.effectAllowed = "move";
        onDrag(true);
      }}
      onDragEnd={() => onDrag(false)}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-[background-color,box-shadow] hover:bg-sidebar-accent/70",
        active &&
          "bg-surface shadow-raised [--avatar-ring:var(--surface)] hover:bg-surface dark:bg-sidebar-accent dark:[--avatar-ring:var(--sidebar-accent)]",
      )}
      data-testid={`sidebar-teammate-${teammate.slug}`}
    >
      <TeammateAvatar
        name={teammate.name}
        color={teammate.color}
        emoji={teammate.emoji}
        size="sm"
        activity={status.activity}
      />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[13.5px] leading-tight font-medium">{teammate.name}</span>
        <span
          className={cn(
            "truncate text-[12px] leading-tight text-muted-foreground",
            status.needsYou && "text-attention-ink",
          )}
          data-testid="teammate-status"
        >
          {status.label}
        </span>
      </span>
    </Link>
  );
}
