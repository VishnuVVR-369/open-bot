import type { ApprovalView, TeammateSummary, Home } from "@open-bot/api";
import { router } from "expo-router";
import { AlertCircle, ChevronRight, Hand, ShieldAlert, Sparkles } from "lucide-react-native";
import { Pressable, View, StyleSheet } from "react-native";
import { TeammateAvatar, needsYouText } from "@/features/teammates/components/teammate-avatar";
import { ApprovalRow } from "@/features/approvals/components/approval-row";
import { useUnsent } from "@/features/chat/outbox/use-outbox";
import { Separator } from "@/components/list-row";
import { Section } from "@/components/section";
import { Text } from "@/components/text";
import { screenHref } from "@/features/computer/screens";
import { haptics } from "@/lib/haptics";
import { ago } from "@/lib/time";
import { space, useColors, radius } from "@/theme";
import { mix } from "@/theme/mix";
import { Callout } from "./callout";
import { TakeoverLater } from "./takeover-later";
import { shared } from "./styles";

/**
 * What needs you, each thing on its own: every approval as a row (strongest, as you can decide it
 * right here), then takeovers, then messages the server refused (each chat's opens it, to retry
 * or delete), then suggested instructions, which open the teammate to decide and aren't counted.
 */
export function NeedsYou({
  home,
  approvals,
  teammates,
  computerOffline,
}: {
  home: Home;
  /** Pending approvals, or null until they've loaded (Home's count stands in until then). */
  approvals: ApprovalView[] | null;
  teammates: TeammateSummary[];
  computerOffline: boolean;
}) {
  const colors = useColors();
  const proposals = home.proposals.flatMap((proposal) => {
    const teammate = teammates.find((entry) => entry.id === proposal.teammateId);
    return teammate ? [{ ...proposal, teammate }] : [];
  });
  const approvalCount = approvals?.length ?? home.pendingApprovals;
  const unsent = useUnsent();
  const refused = [...unsent].filter(([, summary]) => summary.failed);
  const needs = approvalCount + home.takeoverRequests.length + refused.length;
  if (needs === 0 && proposals.length === 0) return null;
  const pendingFill = mix(colors.attention, colors.surface, 0.07);
  return (
    <Section title={needs > 0 ? "Needs you" : "Suggestions"}>
      <View style={{ gap: space(3) }}>
        {approvals && approvals.length > 0 ? (
          <View
            style={[
              styles.approvals,
              {
                backgroundColor: pendingFill,
                borderColor: mix(colors.attention, colors.surface, 0.45),
              },
            ]}
            testID="pending-approvals"
          >
            {approvals.map((approval, index) => (
              <View key={approval.id}>
                {index > 0 && <Separator />}
                <ApprovalRow
                  approval={approval}
                  teammate={teammates.find((teammate) => teammate.id === approval.teammateId)}
                  meta={ago(approval.createdAt)}
                  behind={pendingFill}
                  short
                />
              </View>
            ))}
          </View>
        ) : approvalCount > 0 ? (
          // The list hasn't loaded: the count, with a way to the full list.
          <Callout
            leading={
              <View
                style={[
                  shared.mark,
                  { backgroundColor: mix(colors.attention, colors.surface, 0.22) },
                ]}
              >
                <ShieldAlert size={20} color={colors.attentionInk} />
              </View>
            }
            onPress={() => router.navigate("/approvals")}
            action="Review"
            testID="pending-approvals"
          >
            <Text variant="label">
              {approvalCount === 1
                ? "1 action needs your approval"
                : `${approvalCount} actions need your approval`}
            </Text>
          </Callout>
        ) : null}
        {home.takeoverRequests.map((request) => {
          const teammate = teammates.find((entry) => entry.id === request.teammateId);
          const open = () => router.push(screenHref(request.screenId, request.id));
          // The screen can't be driven while the computer is away: a lighter card, after what
          // you can decide now, that only says when you can.
          return computerOffline ? (
            <TakeoverLater key={request.id} request={request} teammate={teammate} onOpen={open} />
          ) : (
            <Callout
              key={request.id}
              leading={
                teammate ? (
                  <TeammateAvatar {...teammate} size="md" />
                ) : (
                  <Hand size={20} color={colors.attentionInk} />
                )
              }
              onPress={open}
              action="Open"
              testID="takeover-request"
            >
              <Text variant="label">
                {request.teammateName} {needsYouText("takeover").toLowerCase()}
              </Text>
              {request.reason ? (
                <Text variant="small" muted numberOfLines={2} style={styles.calloutBody}>
                  {request.reason}
                </Text>
              ) : null}
            </Callout>
          );
        })}
        {refused.map(([chatId, summary]) => (
          <Callout
            key={chatId}
            leading={
              <View
                style={[
                  shared.mark,
                  { backgroundColor: mix(colors.destructive, colors.surface, 0.14) },
                ]}
              >
                <AlertCircle size={20} color={colors.destructive} />
              </View>
            }
            onPress={() => router.push(`/chats/${chatId}`)}
            action="Open"
            testID="not-sent"
          >
            <Text variant="label">
              {summary.count === 1
                ? "A message wasn't sent"
                : `${summary.count} messages weren't sent`}
            </Text>
            <Text variant="small" muted numberOfLines={2} style={styles.calloutBody}>
              {summary.latest.text || summary.latest.files[0]?.name || "Files"}
            </Text>
          </Callout>
        ))}
        {proposals.map((proposal) => (
          <Pressable
            key={proposal.id}
            onPress={() => {
              haptics.tap();
              router.push(`/teammates/${proposal.teammate.id}`);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Suggestion: ${proposal.teammate.name} suggests new instructions`}
            accessibilityHint="Opens their profile to accept or dismiss it"
            android_ripple={{ color: colors.muted }}
            style={[
              styles.suggestion,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            testID="proposal"
          >
            <View style={[styles.suggestionIcon, { backgroundColor: colors.subtle }]}>
              <Sparkles size={16} color={colors.foreground} />
            </View>
            <View style={{ flex: 1, gap: 1 }}>
              <Text variant="label" numberOfLines={1} style={{ fontSize: 15 }}>
                {proposal.teammate.name} suggests new instructions
              </Text>
              <Text variant="caption" muted numberOfLines={1}>
                Suggestion · see what would change
              </Text>
            </View>
            <ChevronRight size={18} color={colors.mutedForeground} />
          </Pressable>
        ))}
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  calloutBody: { fontSize: 14, lineHeight: 19 },
  approvals: { borderWidth: 1, borderRadius: radius.xl, overflow: "hidden" },
  suggestion: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(3),
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space(4),
    paddingVertical: space(2.5),
    minHeight: 56,
    overflow: "hidden",
  },
  suggestionIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
});
