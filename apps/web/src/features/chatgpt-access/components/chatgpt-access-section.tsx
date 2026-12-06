"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2, MessageSquare } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { attempt } from "@/lib/client/mutate";
import { api, orpc } from "@/lib/client/rpc";
import { cn } from "@/lib/utils";
import { useChatgptAccess } from "../hooks";

function dayText(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * ChatGPT's access to open-bot: whether you allowed it, whether alerts go to it, and Disconnect,
 * which takes it away at once. Connecting starts in ChatGPT, which sends you to sign in and allow it.
 */
export function ChatgptAccessSection() {
  const queryClient = useQueryClient();
  const { data, error, refetch } = useChatgptAccess();
  const [disconnecting, setDisconnecting] = useState(false);
  if (!data)
    return error ? (
      <div className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13.5px]">
        <span className="text-muted-foreground">Couldn&apos;t load this. {error.message}</span>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    ) : (
      <Skeleton className="h-[62px] w-full rounded-xl" />
    );

  async function disconnect() {
    setDisconnecting(true);
    const done = await attempt(api.chatgptAccess.disconnect());
    if (!done.ok) toast.error(done.error);
    else toast.success("ChatGPT is disconnected.");
    await queryClient.invalidateQueries({ queryKey: orpc.chatgptAccess.key() });
    setDisconnecting(false);
  }

  return (
    // On a phone Disconnect goes under the text, so the text keeps the card's width.
    <div
      className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5 rounded-xl border px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
      data-testid="chatgpt-access"
      data-connected={data.connected}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-subtle text-foreground/75">
        <MessageSquare className="size-4" />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="text-[14px] font-medium">ChatGPT</span>
        <span className="text-[13px] text-muted-foreground">
          {data.connected ? (
            // Each phrase stays whole, so a narrow card wraps between them, never inside a date;
            // the dot stays with the first one, and the comma with the phrase before it.
            [
              "Connected",
              data.connectedAt && `since ${dayText(data.connectedAt)}`,
              data.lastActiveAt && `last active ${dayText(data.lastActiveAt)}`,
            ]
              .filter(Boolean)
              .map((phrase, i, phrases) => (
                <Fragment key={i}>
                  {i > 0 && " "}
                  <span className="whitespace-nowrap">
                    {i === 0 && <StatusDot connected />}
                    {phrase}
                    {phrases[i + 1]?.startsWith("last active") && ","}
                  </span>
                </Fragment>
              ))
          ) : (
            <>
              <StatusDot connected={false} />
              Not connected. Add open-bot in ChatGPT to connect it.
            </>
          )}
        </span>
        {data.connected && data.alertsToChatgpt && (
          <span className="text-[13px] text-muted-foreground" data-testid="chatgpt-alerts">
            Alerts go to ChatGPT, and to your phone if it can&apos;t be reached.
          </span>
        )}
      </div>
      {data.connected && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              disabled={disconnecting}
              className="col-start-2 justify-self-start sm:col-start-auto"
            >
              {disconnecting && <Loader2 className="animate-spin" />}
              Disconnect
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Disconnect ChatGPT?</AlertDialogTitle>
              <AlertDialogDescription>
                ChatGPT loses access to open-bot right away. To use open-bot from ChatGPT later, add
                it in ChatGPT and allow it again.
                {data.alertsToChatgpt && " Alerts go back to your phone."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => void disconnect()}>
                Disconnect
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

function StatusDot({ connected }: { connected: boolean }) {
  return (
    <span
      className={cn(
        "mr-1.5 inline-block size-2 rounded-full align-[0.05em]",
        connected ? "bg-done" : "bg-muted-foreground/40",
      )}
      aria-hidden
    />
  );
}
