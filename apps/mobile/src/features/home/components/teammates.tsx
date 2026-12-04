import type { TeammateSummary, ChatSummary } from "@open-bot/api";
import { type Area, areaSummary } from "@open-bot/domain";
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import {
  activityText,
  TeammateAvatar,
  teammateActivity,
  LeadBadge,
  StatusLine,
} from "@/features/teammates/components/teammate-avatar";
import { Card, Section } from "@/components/section";
import { DragOrder, DragRow, type DragHandlers } from "@/components/drag-order";
import { Text } from "@/components/text";
import { conversationWith } from "@/features/chat/chats";
import { haptics } from "@/lib/haptics";
import { useNewDirectChat } from "@/features/chat/hooks";
import { ago } from "@/lib/time";
import { useColors, space } from "@/theme";
import { teammateSections } from "@/features/home/home";
import { arrangeTeammates } from "@/features/teammates/areas";

/**
 * One teammate: their face, name and job, and their status from the fixed list (the same words as
 * the web and the Computer tab). When you last talked is on the right.
 */
function TeammateRow({
  teammate,
  chat,
  first,
  computerOffline,
  onPress,
  drag,
}: {
  teammate: TeammateSummary;
  chat: ChatSummary | undefined;
  first: boolean;
  computerOffline: boolean;
  onPress: () => void;
  /** Holding and dragging it; null for the copy that follows your finger. */
  drag: DragHandlers | null;
}) {
  const colors = useColors();
  const activity = teammateActivity(teammate, computerOffline);
  const unread = Boolean(chat?.unread);
  const state = activityText(activity, teammate.activeRun?.waitingFor);
  return (
    <Pressable
      onPress={onPress}
      onLongPress={drag?.onLongPress}
      onPressOut={drag?.onPressOut}
      accessibilityActions={drag?.accessibilityActions}
      onAccessibilityAction={drag?.onAccessibilityAction}
      accessibilityRole="button"
      accessibilityHint={`Hold to see ${teammate.name}'s profile, or hold and drag to move`}
      accessibilityLabel={[
        teammate.name,
        teammate.isLead ? "lead" : null,
        state,
        teammate.role,
        unread ? "unread" : null,
      ]
        .filter(Boolean)
        .join(", ")}
      android_ripple={{ color: colors.muted }}
      style={[
        styles.teammate,
        !first &&
          drag && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
      ]}
      testID="teammate"
    >
      <TeammateAvatar {...teammate} size="lg" activity={activity} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.nameRow}>
          <Text
            variant="label"
            numberOfLines={1}
            style={[{ flexShrink: 1, fontSize: 16 }, unread && { fontWeight: "700" }]}
          >
            {teammate.name}
          </Text>
          {teammate.isLead && <LeadBadge />}
          <Text variant="small" muted numberOfLines={1} style={{ flexShrink: 1 }}>
            {teammate.role}
          </Text>
          {chat && (
            <Text
              variant="caption"
              muted={!unread}
              style={[{ marginLeft: "auto" }, unread && { fontWeight: "600" }]}
            >
              {ago(chat.lastActivityAt)}
            </Text>
          )}
        </View>
        <View style={styles.previewRow}>
          <View style={{ flex: 1 }}>
            <StatusLine activity={activity} waitingFor={teammate.activeRun?.waitingFor} />
          </View>
          {unread && <View style={[styles.unread, { backgroundColor: colors.foreground }]} />}
        </View>
      </View>
    </Pressable>
  );
}

/**
 * Your teammates: those in no area under "Teammates", then a card per area of life with how it's
 * going ("1 needs you · 2 working"), amber when someone waits on you. Without areas it's one list.
 */
export function Teammates({
  teammates,
  areas,
  chats,
  computerOffline,
  onLift,
}: {
  teammates: TeammateSummary[];
  areas: readonly Area[];
  chats: ChatSummary[];
  computerOffline: boolean;
  /** A row is held up to move: Home stops scrolling until it's put down. */
  onLift: (lifted: boolean) => void;
}) {
  const colors = useColors();
  const newChat = useNewDirectChat();
  const open = (teammate: TeammateSummary) => {
    haptics.tap();
    const chatId =
      teammate.activeRun?.chatId ?? conversationWith(teammate, chats)?.id ?? teammate.directChatId;
    if (chatId) router.push(`/chats/${chatId}`);
    else newChat.mutate(teammate.id);
  };
  const sections = teammateSections(teammates, areas);
  // Each list by its key: teammates in no area under `NONE`, an area's under its id.
  const lists = new Map<string, string[]>([
    [NONE, sections.loose.map((teammate) => teammate.id)],
    ...sections.areas.map(
      ({ area, teammates: members }) =>
        [area.id, members.map((member) => member.id)] as [string, string[]],
    ),
  ]);
  const rows = (list: TeammateSummary[], key: string) =>
    list.map((teammate, index) => (
      <DragRow
        key={teammate.id}
        id={teammate.id}
        list={key}
        label={teammate.name}
        onHold={() => router.push(`/teammates/${teammate.id}`)}
      >
        {(drag) => (
          <TeammateRow
            teammate={teammate}
            chat={conversationWith(teammate, chats)}
            first={index === 0}
            computerOffline={computerOffline}
            onPress={() => open(teammate)}
            drag={drag}
          />
        )}
      </DragRow>
    ));
  return (
    <DragOrder
      lists={lists}
      onLift={onLift}
      onDrop={(list, ids) => void arrangeTeammates(list === NONE ? null : list, ids)}
      style={styles.roster}
    >
      {sections.loose.length > 0 && (
        <Section title="Teammates">
          <Card>{rows(sections.loose, NONE)}</Card>
        </Section>
      )}
      {sections.areas.map(({ area, teammates: members }) => {
        const summary = areaSummary(members, !computerOffline);
        const needsYou = summary.needsYou > 0;
        return (
          <Section
            key={area.id}
            title={area.emoji ? `${area.emoji}  ${area.name}` : area.name}
            action={
              <Text
                variant="caption"
                muted={!needsYou}
                numberOfLines={1}
                style={[styles.summary, needsYou && { color: colors.attentionInk }]}
                testID="area-summary"
              >
                {summary.label}
              </Text>
            }
          >
            <Card tint={needsYou ? colors.attention : undefined}>{rows(members, area.id)}</Card>
          </Section>
        );
      })}
    </DragOrder>
  );
}

/** The key of the list of teammates in no area. */
const NONE = "none";

const styles = StyleSheet.create({
  // The sections keep Home's spacing between them, as they did as its own children.
  roster: { gap: space(7) },
  teammate: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(3.5),
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    minHeight: 72,
  },
  nameRow: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  previewRow: { flexDirection: "row", alignItems: "center", gap: space(2) },
  unread: { width: 9, height: 9, borderRadius: 5 },
  summary: { flexShrink: 1, marginLeft: space(3), textAlign: "right" },
});
