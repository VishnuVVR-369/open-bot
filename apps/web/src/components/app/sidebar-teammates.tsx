"use client";

import { type Area, areaSummary, dropBefore, groupByArea, moveBy } from "@open-bot/domain";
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
import {
  DropLine,
  type DropTarget,
  overRow,
  ROOM_FOR_MENU,
  RowMenu,
  sameOrder,
  sameTarget,
} from "./sidebar-reorder";

/** What a dragged teammate row carries: its id, under a type only these lists accept. */
const DRAG_TYPE = "application/x-open-bot-teammate";

interface Where {
  pathname: string;
  currentChat: ChatSummary | undefined;
  computerOnline: boolean;
  onNavigate?: () => void;
}

/** A list of teammates: an area's, or (null) the one of teammates in no area. */
type List = string | null;

/** How a row reaches the list's drag and its menu. */
interface Arranging {
  dragging: string | null;
  line: DropTarget<List>["line"];
  onDrag: (teammate: TeammateSummary, start: boolean) => void;
  onOver: (event: React.DragEvent<HTMLElement>, teammate: TeammateSummary) => void;
  onMove: (teammate: TeammateSummary, by: -1 | 1) => void;
  /** Where the teammate is in its list, and how long that list is, for its menu. */
  place: (teammate: TeammateSummary) => { index: number; count: number };
}

/**
 * Your teammates in the sidebar, in your order: those in no area on top, then each area as a
 * section you can fold. A folded area still shows who is in it and whether one needs you. Drag a
 * teammate to a new place, in its list or another one, or move it up or down from its menu.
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
  const lists = new Map<List, string[]>([
    [null, groups.loose.map((teammate) => teammate.id)],
    ...groups.areas.map(
      ({ area, teammates: members }) =>
        [area.id, members.map((member) => member.id)] as [List, string[]],
    ),
  ]);
  const listOf = (teammate: TeammateSummary): List =>
    teammate.areaId && lists.has(teammate.areaId) ? teammate.areaId : null;
  // While a teammate is being dragged: which one, from which list, and where it would land.
  const [dragging, setDragging] = useState<{ id: string; from: List } | null>(null);
  const [target, setTarget] = useState<DropTarget<List> | null>(null);
  const orderAfter = (next: DropTarget<List>, id: string) =>
    dropBefore(lists.get(next.list) ?? [], id, next.before);
  const aim = (next: DropTarget<List>) => {
    if (!dragging) return;
    // A place in its own list that leaves the order as it is shows nothing.
    const still =
      dragging.from === next.list &&
      sameOrder(orderAfter(next, dragging.id), lists.get(next.list) ?? []);
    const shown = still ? null : next;
    setTarget((current) => (sameTarget(current, shown) ? current : shown));
  };
  const drop = () => {
    if (dragging && target) void actions.arrange(target.list, orderAfter(target, dragging.id));
    setDragging(null);
    setTarget(null);
  };
  const arranging: Arranging = {
    dragging: dragging?.id ?? null,
    line: target?.line ?? null,
    onDrag: (teammate, start) => {
      setDragging(start ? { id: teammate.id, from: listOf(teammate) } : null);
      if (!start) setTarget(null);
    },
    onOver: (event, teammate) => {
      const list = listOf(teammate);
      aim(overRow(event, list, lists.get(list) ?? [], teammate.id));
    },
    onMove: (teammate, by) => {
      const list = listOf(teammate);
      void actions.arrange(list, moveBy(lists.get(list) ?? [], teammate.id, by));
    },
    place: (teammate) => {
      const ids = lists.get(listOf(teammate)) ?? [];
      return { index: ids.indexOf(teammate.id), count: ids.length };
    },
  };
  const zone = (list: List, open: boolean) => ({
    list,
    dragging: dragging !== null,
    // The whole list lights up when the line can't say where: a folded or empty area.
    lit: target !== null && target.list === list && target.line === null,
    onOver: () => {
      const ids = lists.get(list) ?? [];
      const last = ids.at(-1);
      aim({
        list,
        before: null,
        line: open && last ? { id: last, edge: "bottom" } : null,
      });
    },
    onLeave: () => setTarget((current) => (current?.list === list ? null : current)),
    onDrop: drop,
  });
  const row = (teammate: TeammateSummary) => (
    <TeammateRow key={teammate.id} teammate={teammate} arranging={arranging} {...where} />
  );
  return (
    <>
      <DropZone {...zone(null, true)}>
        {groups.loose.map(row)}
        {groups.loose.length === 0 && dragging?.from && (
          // Nobody is outside an area: a place to drop one taken out of its area.
          <p className="flex h-9 items-center rounded-lg border border-dashed border-sidebar-border px-2.5 text-[12.5px] text-muted-foreground">
            Drop here for no area
          </p>
        )}
      </DropZone>
      {groups.areas.map(({ area, teammates: members }) => {
        const open = !folded.has(area.id);
        // Folded, it still shows the teammate you're on, so the sidebar always says where you are.
        const shown = open ? members : members.filter((member) => isCurrent(member, where));
        const summary = areaSummary(members, where.computerOnline);
        return (
          <DropZone key={area.id} {...zone(area.id, open && members.length > 0)} className="mt-1.5">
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

/** A list a dragged teammate can be dropped on: an area, or none (`list` null). */
function DropZone({
  dragging,
  lit,
  onOver,
  onLeave,
  onDrop,
  className,
  children,
}: {
  list: List;
  dragging: boolean;
  lit: boolean;
  /** Over the list but no row: the teammate would go last. */
  onOver: () => void;
  onLeave: () => void;
  onDrop: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      onDragOver={(event) => {
        if (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onOver();
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onLeave();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        onDrop();
      }}
      className={cn(
        "flex flex-col gap-0.5 rounded-lg transition-[background-color,box-shadow]",
        lit && "bg-sidebar-accent/60 ring-1 ring-sidebar-border",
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
  arranging,
  pathname,
  currentChat,
  computerOnline,
  onNavigate,
}: { teammate: TeammateSummary; arranging: Arranging } & Where) {
  const href = teammate.directChatId
    ? `/chats/${teammate.directChatId}`
    : `/teammates/${teammate.id}`;
  const active = isCurrent(teammate, { pathname, currentChat });
  const status = teammateStatus(teammate, computerOnline);
  const { index, count } = arranging.place(teammate);
  return (
    <div
      className={cn("group/row relative", arranging.dragging === teammate.id && "opacity-50")}
      onDragOver={(event) => {
        if (!arranging.dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        // The row says where; the list around it only accepts the drop.
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        arranging.onOver(event, teammate);
      }}
    >
      {arranging.line?.id === teammate.id && <DropLine edge={arranging.line.edge} />}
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
          arranging.onDrag(teammate, true);
        }}
        onDragEnd={() => arranging.onDrag(teammate, false)}
        className={cn(
          "flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-[background-color,box-shadow] hover:bg-sidebar-accent/70",
          ROOM_FOR_MENU,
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
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13.5px] leading-tight font-medium">
              {teammate.name}
            </span>
            {teammate.isLead && (
              <span className="shrink-0 rounded-full bg-sidebar-accent px-1.5 text-[10.5px] leading-[16px] font-medium text-muted-foreground">
                Lead
              </span>
            )}
          </span>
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
      <RowMenu
        name={teammate.name}
        index={index}
        count={count}
        onMove={(by) => arranging.onMove(teammate, by)}
      />
    </div>
  );
}
