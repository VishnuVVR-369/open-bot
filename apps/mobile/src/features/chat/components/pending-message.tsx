import type { TeammateSummary } from "@open-bot/api";
import { fileKind } from "@open-bot/domain";
import { Image } from "expo-image";
import * as Clipboard from "expo-clipboard";
import {
  AlertCircle,
  Clock,
  Copy,
  Paperclip,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react-native";
import { memo, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Sheet, SheetItem } from "@/components/sheet";
import { Text } from "@/components/text";
import { haptics } from "@/lib/haptics";
import { deleteMessage, deleteRefused, retryMessage, type OutboxFile } from "@/lib/outbox";
import { pendingText, type PendingMessage } from "@/features/chat/outbox/pending";
import { radius, space, useColors } from "@/theme";
import { EditPendingSheet } from "./edit-pending-sheet";
import { MessageBubble, MessageFiles } from "./user-message";

/** How long a send may take before it says "Sending…", so a quick one shows no flash of words. */
const QUIET_MS = 1_500;

/**
 * A message you wrote that the server doesn't have yet: the same bubble as a sent one, with
 * where it stands under it. Tap it to copy its words; until an attempt to send it starts you can
 * edit or delete it too. Refused, it has Retry and Delete; refused because its chat is gone,
 * Retry can't help, so the last of them offers to delete them all.
 */
export const PendingMessageView = memo(function PendingMessageView({
  pending,
  members,
  isGroup,
  editable = true,
}: {
  pending: PendingMessage;
  members: TeammateSummary[];
  isGroup: boolean;
  /** Whether its words may change here: only where the chat is loaded, to work out its mentions. */
  editable?: boolean;
}) {
  const colors = useColors();
  const { item, status, canDelete, showStatus, refusedWithChat } = pending;
  const chatGone = refusedWithChat > 0;
  const canEdit = pending.canEdit && editable;
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const slow = useAfter(status === "sending", QUIET_MS);
  const failed = status === "failed";
  // Refused, it says so in two words with the icon, and why on its own lines under them: a
  // wrapped line beside the icon would leave the icon far from its words.
  const text =
    !showStatus || (status === "sending" && !slow)
      ? null
      : failed
        ? "Not sent"
        : pendingText(status, item.error);
  // The words for the screen reader, even where the line isn't drawn.
  const spoken = pendingText(status, item.error);
  const tone = failed ? colors.destructive : colors.mutedForeground;

  const remove = () => {
    setMenuOpen(false);
    if (deleteMessage(item.clientId)) haptics.warning();
  };
  const removeAll = () => {
    setMenuOpen(false);
    if (deleteRefused(item.chatId) > 0) haptics.warning();
  };
  const copy = () => {
    setMenuOpen(false);
    haptics.success();
    void Clipboard.setStringAsync(item.text);
  };
  const hasWords = item.text.length > 0;

  return (
    <View style={styles.wrap} testID="pending-message">
      <Pressable
        onPress={hasWords || canEdit || canDelete ? () => setMenuOpen(true) : undefined}
        disabled={!hasWords && !canEdit && !canDelete}
        accessibilityRole="button"
        accessibilityLabel={`${item.text}. ${spoken ?? "Sending"}`}
        accessibilityHint={
          canEdit ? "Copy, edit or delete it before it's sent" : hasWords ? "Copy it" : undefined
        }
        style={styles.body}
      >
        <MessageFiles attachments={item.attachments} />
        {item.files.length > 0 && (
          <View style={styles.files}>
            {item.files.map((file) => (
              <KeptFile key={file.uploadId} file={file} />
            ))}
          </View>
        )}
        <MessageBubble text={item.text} />
      </Pressable>
      {text !== null && (
        <View style={styles.status} testID={`pending-${status}`}>
          {status === "sending" ? (
            <ActivityIndicator size={11} color={tone} />
          ) : failed ? (
            <AlertCircle size={13} color={tone} />
          ) : status === "retrying" ? (
            <RotateCcw size={12} color={tone} />
          ) : (
            <Clock size={12} color={tone} />
          )}
          <Text variant="caption" style={[styles.statusText, { color: tone }]} numberOfLines={3}>
            {text}
          </Text>
        </View>
      )}
      {failed && showStatus && item.error && (
        <Text variant="caption" style={[styles.reason, { color: tone }]} numberOfLines={4}>
          {item.error}
        </Text>
      )}
      {failed && chatGone && showStatus && (
        <View style={styles.actions}>
          <SmallAction
            label={refusedWithChat > 1 ? `Delete all ${refusedWithChat}` : "Delete"}
            onPress={removeAll}
            testID="pending-delete-all"
            color={colors.foreground}
          />
        </View>
      )}
      {failed && !chatGone && (
        <View style={styles.actions}>
          <SmallAction
            label="Delete"
            onPress={remove}
            testID="pending-delete"
            color={colors.mutedForeground}
          />
          <SmallAction
            label="Retry"
            onPress={() => {
              haptics.press();
              retryMessage(item.clientId);
            }}
            testID="pending-retry"
            color={colors.foreground}
          />
        </View>
      )}
      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} testID="pending-menu">
        {hasWords && (
          <SheetItem
            icon={<Copy size={20} color={colors.foreground} />}
            label="Copy"
            onPress={copy}
            testID="pending-copy"
          />
        )}
        {canEdit && (
          <SheetItem
            icon={<Pencil size={20} color={colors.foreground} />}
            label="Edit"
            onPress={() => {
              setMenuOpen(false);
              setEditing(true);
            }}
            testID="pending-edit"
          />
        )}
        {failed && !chatGone && (
          <SheetItem
            icon={<RotateCcw size={20} color={colors.foreground} />}
            label="Retry"
            onPress={() => {
              setMenuOpen(false);
              retryMessage(item.clientId);
            }}
          />
        )}
        <SheetItem
          icon={<Trash2 size={20} color={colors.destructive} />}
          label="Delete"
          destructive
          disabled={!canDelete}
          onPress={remove}
          testID="pending-menu-delete"
        />
      </Sheet>
      <EditPendingSheet
        open={editing}
        onClose={() => setEditing(false)}
        item={item}
        members={members}
        isGroup={isGroup}
      />
    </View>
  );
});

/** A file picked while offline, from the phone until it's uploaded. */
function KeptFile({ file }: { file: OutboxFile }) {
  const colors = useColors();
  if (fileKind(file.name) === "image")
    return (
      <View
        style={[styles.thumb, { backgroundColor: colors.subtle, borderColor: colors.border }]}
        accessibilityLabel={file.name}
      >
        <Image source={{ uri: file.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
      </View>
    );
  return (
    <View style={[styles.chip, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <Paperclip size={14} color={colors.mutedForeground} />
      <Text variant="small" numberOfLines={1} style={{ flexShrink: 1, fontSize: 13.5 }}>
        {file.name}
      </Text>
    </View>
  );
}

function SmallAction({
  label,
  onPress,
  color,
  testID,
}: {
  label: string;
  onPress: () => void;
  color: string;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={8}
      style={styles.action}
      testID={testID}
    >
      <Text variant="label" style={{ color, fontSize: 14 }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** True once `on` has held for `ms`. */
function useAfter(on: boolean, ms: number): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    setPassed(false);
    if (!on) return;
    const timer = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return passed;
}

const styles = StyleSheet.create({
  wrap: { alignItems: "flex-end", gap: space(1.5) },
  body: { alignItems: "flex-end", gap: space(1.5), alignSelf: "stretch" },
  files: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space(1.5) },
  thumb: {
    width: 200,
    height: 150,
    borderRadius: radius.xl + 4,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(1.5),
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space(2.5),
    minHeight: 34,
    maxWidth: 260,
    overflow: "hidden",
  },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(1.5),
    maxWidth: "85%",
    paddingRight: space(1),
  },
  statusText: { flexShrink: 1, textAlign: "right" },
  reason: { maxWidth: "85%", paddingRight: space(1), textAlign: "right", marginTop: -space(1) },
  actions: { flexDirection: "row", gap: space(5), paddingRight: space(1) },
  action: { minHeight: 32, justifyContent: "center" },
});
