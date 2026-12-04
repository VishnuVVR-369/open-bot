"use client";

import { ArrowDown, ArrowUp, Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * Putting sidebar rows in your own order: drag a row to a new place, or move it a place up or
 * down from its menu, which works by keyboard and on a touch screen too.
 */

/** Where a dragged row would land: in `list`, just before `before` (last when null). */
export interface DropTarget<L> {
  list: L;
  before: string | null;
  /** The row whose edge shows the line, or none when the whole list lights up instead. */
  line: { id: string; edge: "top" | "bottom" } | null;
}

/** Over a row: just above it in its top half, just below it in its bottom half. */
export function overRow<L>(
  event: React.DragEvent<HTMLElement>,
  list: L,
  ids: readonly string[],
  rowId: string,
): DropTarget<L> {
  const rect = event.currentTarget.getBoundingClientRect();
  const top = event.clientY < rect.top + rect.height / 2;
  return {
    list,
    before: top ? rowId : (ids[ids.indexOf(rowId) + 1] ?? null),
    line: { id: rowId, edge: top ? "top" : "bottom" },
  };
}

export function sameTarget<L>(a: DropTarget<L> | null, b: DropTarget<L> | null): boolean {
  return (
    a?.list === b?.list &&
    a?.before === b?.before &&
    a?.line?.id === b?.line?.id &&
    a?.line?.edge === b?.line?.edge
  );
}

export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** The line where a dragged row would land, in the gap above or below a row. */
export function DropLine({ edge }: { edge: "top" | "bottom" }) {
  return (
    <span
      aria-hidden
      data-testid="drop-line"
      className={cn(
        // A ring at its start, so it reads as a place between rows and not a heading's rule.
        "pointer-events-none absolute right-1.5 left-2.5 z-10 h-0.5 rounded-full bg-primary/70",
        "before:absolute before:top-1/2 before:-left-2 before:size-2 before:-translate-y-1/2 before:rounded-full before:border-2 before:border-primary/70 before:bg-sidebar",
        edge === "top" ? "-top-0.5" : "-bottom-0.5",
      )}
    />
  );
}

/**
 * A row's menu: move it a place up or down in its list. It shows while you point at the row or
 * tab to it, and always on a touch screen, where there is no dragging.
 */
export function RowMenu({
  name,
  index,
  count,
  onMove,
}: {
  name: string;
  index: number;
  count: number;
  onMove: (by: -1 | 1) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`${name} options`}
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuItem disabled={index <= 0} onSelect={() => onMove(-1)}>
          <ArrowUp />
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index >= count - 1} onSelect={() => onMove(1)}>
          <ArrowDown />
          Move down
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Room on the right of a row's link for its menu, while the menu shows. */
export const ROOM_FOR_MENU =
  "group-hover/row:pr-8 group-has-[[data-state=open]]/row:pr-8 group-has-[:focus-visible]/row:pr-8 pointer-coarse:pr-8";
