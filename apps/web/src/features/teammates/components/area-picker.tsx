"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { Label } from "@/components/ui/label";
import { useAppState } from "@/features/app-shell";
import { cn } from "@/lib/utils";
import { AreaDialog } from "./area-dialog";

const chip =
  "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** Which area of life a teammate is listed under, as chips: one of your areas, or none. */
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
  return (
    <div className="flex flex-col gap-2.5">
      <Label id="teammate-area">Area</Label>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="teammate-area">
        {options.map((area) => {
          const checked = value === area.id;
          return (
            <button
              key={area.id ?? "none"}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => onChange(area.id)}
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
