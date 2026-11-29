"use client";

import { MAX_GROUP_TEAMMATES } from "@open-bot/api";
import { Check, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { TeammateAvatar } from "@/components/teammate-avatar";
import { focusComposer } from "@/features/chat";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { attempt } from "@/lib/client/mutate";
import { api } from "@/lib/client/rpc";
import type { TeammateSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

export function NewGroupDialog({ teammates }: { teammates: TeammateSummary[] }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  // The group's chat, when the dialog closes because it was made and the app moves to it.
  const created = useRef<string | null>(null);

  const full = selected.length >= MAX_GROUP_TEAMMATES;

  function toggle(id: string) {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((x) => x !== id)
        : current.length < MAX_GROUP_TEAMMATES
          ? [...current, id]
          : current,
    );
  }

  function submit() {
    startTransition(async () => {
      const result = await attempt(api.chats.createGroup({ title, teammateIds: selected }));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      created.current = result.data.chatId;
      setOpen(false);
      setTitle("");
      setSelected([]);
      router.push(`/chats/${result.data.chatId}`);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A group made after the dialog was already closed mustn't change the next close.
        if (next) created.current = null;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label="New group chat">
          <Plus />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          // Focus goes to the new chat's message box rather than back to the sidebar's button,
          // which would close the @mention menu of anything typed there meanwhile. The chat may
          // not be on screen yet (the one being left can be), so its box takes the focus as it
          // appears. Focus you already moved stays where it is.
          const chatId = created.current;
          if (!chatId) return;
          created.current = null;
          event.preventDefault();
          if (document.activeElement === document.body) focusComposer(chatId);
        }}
      >
        <DialogHeader>
          <DialogTitle>New group chat</DialogTitle>
          <DialogDescription>
            Your message goes to the lead teammate, or to whoever you @mention. They hand work to
            each other when it fits someone else&apos;s job.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="group-title">Name</Label>
            <Input
              id="group-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Launch week"
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label>Teammates</Label>
            <div className="-mx-1 flex max-h-[min(40vh,320px)] flex-col gap-1 overflow-y-auto px-1 py-0.5">
              {teammates.map((teammate) => {
                const checked = selected.includes(teammate.id);
                return (
                  <button
                    type="button"
                    key={teammate.id}
                    role="checkbox"
                    aria-checked={checked}
                    disabled={full && !checked}
                    onClick={() => toggle(teammate.id)}
                    className={cn(
                      "flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50",
                      checked && "border-foreground/40 bg-muted",
                    )}
                  >
                    <TeammateAvatar
                      name={teammate.name}
                      color={teammate.color}
                      emoji={teammate.emoji}
                      size="sm"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm font-medium">{teammate.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {teammate.role}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "flex size-5 items-center justify-center rounded-md border",
                        checked && "border-foreground bg-foreground text-background",
                      )}
                    >
                      {checked && <Check className="size-3.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
            {full && (
              <p className="text-xs text-muted-foreground">
                A group can have up to {MAX_GROUP_TEAMMATES} teammates.
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={pending || selected.length < 2 || !title.trim()}>
            Create group
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
