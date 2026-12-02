"use client";

import type { Area } from "@open-bot/domain";
import { ArrowDown, ArrowUp, Ellipsis, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useAreaActions } from "../areas";
import { AreaDialog } from "./area-dialog";

/** What you can do with an area: rename it, move it up or down, or delete it. */
export function AreaMenu({
  area,
  areas,
  members,
  className,
}: {
  area: Area;
  /** Every area, in order. */
  areas: readonly Area[];
  /** How many teammates are in it, for what deleting it says. */
  members: number;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const actions = useAreaActions();
  const index = areas.findIndex((entry) => entry.id === area.id);
  const move = (by: -1 | 1) => {
    const order = areas.map((entry) => entry.id);
    [order[index], order[index + by]] = [order[index + by]!, order[index]!];
    void actions.reorder(order);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`${area.name} options`}
            className={cn("data-[state=open]:opacity-100", className)}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index <= 0} onSelect={() => move(-1)}>
            <ArrowUp />
            Move up
          </DropdownMenuItem>
          <DropdownMenuItem disabled={index >= areas.length - 1} onSelect={() => move(1)}>
            <ArrowDown />
            Move down
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2 />
            Delete area
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AreaDialog open={editing} onOpenChange={setEditing} area={area} areas={areas} />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {area.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {members === 0
                ? "Nobody is in it."
                : `${members === 1 ? "Its teammate stays" : `Its ${members} teammates stay`} on your team, in no area.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void actions.remove(area.id)}>
              Delete area
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
