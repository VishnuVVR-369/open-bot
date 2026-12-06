"use client";

import { useEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { ChatgptAccessSection } from "@/features/chatgpt-access";
import { ConnectionsSection, EmailSection } from "@/features/integrations";
import { PushSection } from "./push-section";
import { ProfileEditor } from "./profile-editor";
import { PasswordSection } from "./password-section";
import { Section } from "./section";
import { ChatgptSection } from "./chatgpt-section";
import { BrowsingSection } from "./browsing-section";
import { TimezoneSection } from "./timezone-section";
import { NotificationsSection } from "./notifications-section";
import { PasskeySection } from "./passkey-section";
import { FallbackSection } from "./fallback-section";
import { UsageSection } from "./usage-section";
import { ProfileBlock } from "./profile-block";
import { AppearanceSection } from "./appearance-section";
import { GROUPS, type GroupId, SettingsNav } from "./settings-nav";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function useHash() {
  return useSyncExternalStore(
    subscribeHash,
    () => decodeURIComponent(window.location.hash.slice(1)),
    () => "",
  );
}

function groupFor(hash: string): GroupId {
  return (
    GROUPS.find((group) => group.id === hash || group.sections.includes(hash))?.id ?? "account"
  );
}

function GroupContent({ group, hash }: { group: GroupId; hash: string }) {
  switch (group) {
    case "account":
      return (
        <>
          <ProfileBlock />
          <Section
            id="chatgpt"
            title="ChatGPT"
            description="Your teammates run on your ChatGPT plan through Codex on the computer."
          >
            <ChatgptSection />
          </Section>
          <Section
            id="plan"
            title="When your plan runs out"
            description="Teammates use your ChatGPT plan first. If its limit is reached, they can continue on an OpenAI API key, up to a monthly cap."
          >
            <FallbackSection />
          </Section>
          <Section id="usage" title="Usage" description="Tokens your teammates used this month.">
            <UsageSection />
          </Section>
          <Section
            id="timezone"
            title="Timezone"
            description="Used for schedules, and so your teammates know what time it is for you."
          >
            <TimezoneSection />
          </Section>
        </>
      );
    case "memory":
      return (
        <Section
          id="about"
          title="About you"
          description="Facts and preferences every teammate can use, with where each came from. Suggestions become memory when you confirm them."
        >
          <ProfileEditor />
        </Section>
      );
    case "appearance":
      return (
        <Section
          id="appearance"
          title="Appearance"
          description="How open-bot looks on this device."
        >
          <AppearanceSection />
        </Section>
      );
    case "notifications":
      return (
        <Section
          id="notifications"
          title="Notifications"
          description="Know when a teammate finishes or needs you, on this computer and your phone."
        >
          <PushSection fallback={<NotificationsSection />} />
        </Section>
      );
    case "connections":
      return (
        <>
          <Section
            id="connections"
            title="Connections"
            description="Your Gmail, Calendar and Notion, and other services your teammates use through MCP, like GitHub or your own API."
          >
            <ConnectionsSection />
          </Section>
          <Section
            id="chatgpt-access"
            title="ChatGPT access"
            description="Run your team from ChatGPT. Once you allow it, ChatGPT can see your teammates and their work, hand them work, relay your answers and approvals, and get your alerts. It stays connected until you disconnect it, or after 30 days without use."
          >
            <ChatgptAccessSection />
          </Section>
          <Section
            id="email"
            title="Email"
            description="An address for every teammate. Forward them receipts, threads and requests; they answer from their own address."
          >
            <EmailSection />
          </Section>
          <Section
            id="browsing"
            title="Browsing"
            description="Websites often block cloud IPs. Your Mac's desktop app, or your phone, can carry the computer's browser over your own connection."
          >
            <BrowsingSection />
          </Section>
        </>
      );
    case "security":
      return (
        <>
          <Section id="password" title="Password" description="The password you sign in with.">
            <PasswordSection startWithReset={hash === "set-password"} />
          </Section>
          <Section
            id="passkeys"
            title="Passkeys"
            description="Sign in with Touch ID or your phone instead of a password. A passkey also gets you in if you forget your password."
          >
            <PasskeySection />
          </Section>
        </>
      );
  }
}

export function SettingsView() {
  const hash = useHash();
  const group = groupFor(hash);
  // A link to one section (#email) opens its group, then shows that section.
  useEffect(() => {
    if (!hash || hash === group) return;
    document.getElementById(hash)?.scrollIntoView({ block: "start" });
  }, [hash, group]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 md:grid-cols-[176px_minmax(0,1fr)] md:gap-12">
      <SettingsNav current={group} />
      <div
        key={group}
        className={cn("flex min-w-0 flex-col gap-10", group === "security" && "max-w-[600px]")}
        data-testid={`settings-${group}`}
      >
        <GroupContent group={group} hash={hash} />
      </div>
    </div>
  );
}
