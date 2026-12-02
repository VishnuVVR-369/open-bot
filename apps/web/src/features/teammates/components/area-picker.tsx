"use client";

import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Label } from "@/components/ui/label";
import { useAppState } from "@/features/app-shell";
import { cn } from "@/lib/utils";
import { AreaDialog } from "./area-dialog";

const chip =
  "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * Which area of life a teammate is listed under, as chips: one of your areas, or none. A radio
 * group: one tab stop, and the arrow keys move the choice.
 */
export function AreaPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (areaId: string | null) => void;
}) {
  const { data: state } = useAppState();
  const areas = state?.areas ?? [];
  const [adding, setAdding] = useState(false);
  const options = [{ id: null, name: "None", emoji: "" }, ...areas];
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  // The chosen chip takes the tab stop; None if the choice isn't one of the chips.
  const chosen = Math.max(
    0,
    options.findIndex((area) => area.id === value),
  );
  const step = (event: React.KeyboardEvent, index: number) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const to =
      by !== undefined
        ? (index + by + options.length) % options.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? options.length - 1
            : null;
    if (to === null) return;
    event.preventDefault();
    radios.current[to]?.focus();
    onChange(options[to]!.id);
  };
  return (
    <div className="flex flex-col gap-2.5">
      <Label id="teammate-area">Area</Label>
      <div className="flex flex-wrap gap-1.5">
        <div className="contents" role="radiogroup" aria-labelledby="teammate-area">
          {options.map((area, index) => {
            const checked = value === area.id;
            return (
              <button
                key={area.id ?? "none"}
                ref={(element) => {
                  radios.current[index] = element;
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={index === chosen ? 0 : -1}
                onClick={() => onChange(area.id)}
                onKeyDown={(event) => step(event, index)}
                className={cn(
                  chip,
                  checked
                    ? "border-foreground/40 bg-muted font-medium text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {area.emoji && <span aria-hidden>{area.emoji}</span>}
                {area.name}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cn(chip, "border-dashed text-muted-foreground")}
        >
          <Plus className="size-3.5" />
          New area
        </button>
      </div>
      <AreaDialog open={adding} onOpenChange={setAdding} areas={areas} onCreated={onChange} />
    </div>
  );
}
