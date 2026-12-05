"use client";

import { Ban, Loader2, MessageSquare, RefreshCw, ShieldAlert, Users } from "lucide-react";
import { useState } from "react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

/** What ChatGPT gets when you allow it, said plainly. */
const GRANTS = [
  {
    icon: Users,
    title: "See your teammates",
    body: "Their names, jobs and areas, and whether each one is working or needs you.",
  },
  {
    icon: Ban,
    title: "Nothing else for now",
    body: "It can't change anything, start work, or read your chats and files.",
  },
] as const;

const STAY_CONNECTED = {
  icon: RefreshCw,
  title: "Stay connected",
  body: "It keeps access until you disconnect it, so you only see this page when you connect.",
} as const;

/**
 * Allow or deny ChatGPT. Better Auth's client sends the signed request from this page's URL with
 * your answer, and follows the reply: back to ChatGPT, with a code or with "access denied".
 */
export function ConsentForm({
  email,
  request,
}: {
  email: string;
  /** The request this page was opened with, or null when it came without one. */
  request: { stayConnected: boolean } | null;
}) {
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(accept: boolean) {
    setPending(accept ? "allow" : "deny");
    setError(null);
    const result = await authClient.oauth2.consent({ accept });
    if (result.error) {
      setError(
        result.error.message ??
          "This request has expired. Go back to ChatGPT and connect open-bot again.",
      );
      setPending(null);
    }
    // On success the client is already on its way back to ChatGPT; stay pending until it leaves.
  }

  if (!request)
    return (
      <div className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold">Nothing to allow</h1>
        <p className="text-[14.5px] text-muted-foreground">
          This page opens when ChatGPT asks to use open-bot. Start from ChatGPT to connect it.
        </p>
      </div>
    );

  const grants = request.stayConnected ? [...GRANTS, STAY_CONNECTED] : GRANTS;
  return (
    <div className="flex flex-col gap-7" data-testid="chatgpt-consent">
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2" aria-hidden>
          <ChatgptMark />
          <span className="h-px w-5 bg-border" />
          <Logo className="size-10" />
        </div>
        <div className="flex flex-col gap-2">
          <h1 className="text-[28px] leading-tight font-semibold">Allow ChatGPT?</h1>
          <p className="text-[14.5px] text-muted-foreground">
            <span className="font-medium text-foreground">ChatGPT</span>{" "}
            <span className="whitespace-nowrap">(chatgpt.com)</span> wants to use open-bot for{" "}
            <span className="font-medium break-words text-foreground">{email}</span>.
          </p>
        </div>
      </div>
      <ul className="flex flex-col gap-4 rounded-xl border bg-subtle/40 px-4 py-4">
        {grants.map(({ icon: Icon, title, body }) => (
          <li key={title} className="flex gap-3">
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="flex flex-col gap-0.5">
              <span className="text-[14px] font-medium">{title}</span>
              <span className="text-[13px] text-muted-foreground">{body}</span>
            </span>
          </li>
        ))}
      </ul>
      {/* Anyone can add your open-bot in their own ChatGPT and send you this page's link. */}
      <p className="flex gap-2.5 text-[13px] text-foreground/80" data-testid="consent-warning">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span>
          Allow only if you just added open-bot in your own ChatGPT. If someone sent you this link,
          choose Deny.
        </span>
      </p>
      {error && (
        <p role="alert" className="rounded-md bg-destructive/8 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2.5">
        <Button size="lg" onClick={() => void answer(true)} disabled={pending !== null}>
          {pending === "allow" && <Loader2 className="animate-spin" />}
          Allow
        </Button>
        <Button
          size="lg"
          variant="outline"
          onClick={() => void answer(false)}
          disabled={pending !== null}
        >
          {pending === "deny" && <Loader2 className="animate-spin" />}
          Deny
        </Button>
      </div>
      <p className="text-[12.5px] text-muted-foreground">
        You can disconnect ChatGPT at any time in Settings, under Connections.
      </p>
    </div>
  );
}

/** A neutral mark for ChatGPT, not OpenAI's logo: the one its card in Settings shows. */
function ChatgptMark() {
  return (
    <span className="flex size-10 items-center justify-center rounded-[10px] border bg-subtle text-foreground/75">
      <MessageSquare className="size-[18px]" />
    </span>
  );
}
