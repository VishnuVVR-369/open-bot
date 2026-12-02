"use client";

import { type Area, areaSuggestions, lastGlyph, MAX_AREAS } from "@open-bot/domain";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useAreaActions } from "../areas";

/**
 * A new area, or renaming one (`area`). A new one starts from the suggestions you don't have yet,
 * or a name and emoji of your own.
 */
export function AreaDialog({
  open,
  onOpenChange,
  area,
  areas,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  area?: Area;
  areas: readonly Area[];
  onCreated?: (areaId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        onKeyDown={(event) => {
          // React passes events up through the portal: ⌘S anywhere in the dialog, its close
          // button too, mustn't reach the teammate form around it and save that.
          if ((event.metaKey || event.ctrlKey) && event.key === "s") {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {/* Mounted while open, so each opening starts from the area as it is now. */}
        {open && (
          <AreaFields
            area={area}
            areas={areas}
            onDone={(areaId) => {
              onOpenChange(false);
              if (areaId) onCreated?.(areaId);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AreaFields({
  area,
  areas,
  onDone,
}: {
  area?: Area;
  areas: readonly Area[];
  onDone: (createdId?: string) => void;
}) {
  const [name, setName] = useState(area?.name ?? "");
  const [emoji, setEmoji] = useState(area?.emoji ?? "");
  const [pending, startTransition] = useTransition();
  const actions = useAreaActions();
  const suggestions = area ? [] : areaSuggestions(areas);
  const full = !area && areas.length >= MAX_AREAS;

  function submit() {
    startTransition(async () => {
      const input = { name: name.trim(), emoji };
      if (area) {
        if (await actions.update(area.id, input)) onDone();
        return;
      }
      const created = await actions.create(input);
      if (created) onDone(created.areaId);
    });
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        // React passes events up through the portal: a form around the dialog (the teammate's)
        // mustn't take this as its own submit.
        event.stopPropagation();
        if (!pending && name.trim() && !full) submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{area ? "Edit area" : "New area"}</DialogTitle>
        <DialogDescription>
          {area
            ? "Its teammates stay in it."
            : "Group teammates by the part of your life they help with. It only changes how they're listed."}
        </DialogDescription>
      </DialogHeader>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested areas">
          {suggestions.map((suggestion) => {
            const picked = name === suggestion.name && emoji === suggestion.emoji;
            return (
              <button
                key={suggestion.name}
                type="button"
                aria-pressed={picked}
                onClick={() => {
                  setName(suggestion.name);
                  setEmoji(suggestion.emoji);
                }}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  picked && "border-foreground/40 bg-muted font-medium",
                )}
              >
                <span aria-hidden>{suggestion.emoji}</span>
                {suggestion.name}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex items-end gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="area-emoji">Emoji</Label>
          <Input
            id="area-emoji"
            value={emoji}
            onChange={(event) => setEmoji(lastGlyph(event.target.value))}
            className="size-10 px-0 text-center text-[18px] md:text-[18px]"
            aria-describedby="area-emoji-hint"
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Label htmlFor="area-name">Name</Label>
          <Input
            id="area-name"
            value={name}
            maxLength={30}
            onChange={(event) => setName(event.target.value)}
            placeholder="Side projects"
            autoFocus
            className="h-10"
          />
        </div>
      </div>
      <p id="area-emoji-hint" className="-mt-2 text-[12.5px] text-muted-foreground">
        {full ? `You can have up to ${MAX_AREAS} areas.` : "The emoji is optional."}
      </p>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !name.trim() || full}>
          {area ? "Save" : "Add area"}
        </Button>
      </DialogFooter>
    </form>
  );
}
