"use client";

import { dropBefore, moveBy } from "@open-bot/domain";
import { Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useGroupChatOrder } from "@/features/chat";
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

/** What a dragged group chat row carries: its id, under a type only this list accepts. */
const DRAG_TYPE = "application/x-open-bot-group-chat";

/**
 * Your group chats in the sidebar, in your order: a new one goes on top. Drag one to a new place,
 * or move it from its menu.
 */
export function SidebarGroupChats({
  groups,
  teammates,
  currentChatId,
  computerOnline,
  onNavigate,
}: {
  /** Your group chats, in your order. */
  groups: ChatSummary[];
  teammates: TeammateSummary[];
  currentChatId: string | null;
  computerOnline: boolean;
  onNavigate?: () => void;
}) {
  const reorder = useGroupChatOrder();
  const ids = groups.map((chat) => chat.id);
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget<null> | null>(null);
  const aim = (next: DropTarget<null>) => {
    if (!dragging) return;
    // A place that leaves the order as it is shows no line.
    const shown = sameOrder(dropBefore(ids, dragging, next.before), ids) ? null : next;
    setTarget((current) => (sameTarget(current, shown) ? current : shown));
  };
  const drop = () => {
    if (!dragging || !target) return;
    void reorder(dropBefore(ids, dragging, target.before));
  };
  const end = () => {
    setDragging(null);
    setTarget(null);
  };
  return (
    <div
      className="flex flex-col gap-0.5"
      onDragOver={(event) => {
        if (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(null);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        drop();
        end();
      }}
    >
      {groups.map((chat, index) => {
        const members = teammates.filter((teammate) => chat.memberIds.includes(teammate.id));
        const current = chat.id === currentChatId;
        return (
          <div
            key={chat.id}
            className={cn("group/row relative", dragging === chat.id && "opacity-50")}
            onDragOver={(event) => {
              if (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
              aim(overRow(event, null, ids, chat.id));
            }}
          >
            {target?.line?.id === chat.id && <DropLine edge={target.line.edge} />}
            <Link
              href={`/chats/${chat.id}`}
              onClick={onNavigate}
              aria-current={current ? "page" : undefined}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, chat.id);
                event.dataTransfer.effectAllowed = "move";
                setDragging(chat.id);
              }}
              onDragEnd={end}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-[background-color,box-shadow] hover:bg-sidebar-accent/70",
                ROOM_FOR_MENU,
                current && "bg-surface shadow-raised hover:bg-surface dark:bg-sidebar-accent",
              )}
              data-testid={`sidebar-group-${chat.title}`}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-sidebar-accent text-muted-foreground">
                <Users className="size-3.5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] leading-tight font-medium">
                  {chat.title}
                </span>
                <span className="truncate text-[12px] leading-tight text-muted-foreground">
                  {members.map((member) => member.name).join(", ")}
                </span>
              </span>
              {chat.active && computerOnline && (
                <span
                  className="size-2 shrink-0 animate-tally rounded-full bg-working"
                  aria-label="Working"
                />
              )}
            </Link>
            <RowMenu
              name={chat.title}
              index={index}
              count={groups.length}
              onMove={(by) => void reorder(moveBy(ids, chat.id, by))}
            />
          </div>
        );
      })}
    </div>
  );
}
