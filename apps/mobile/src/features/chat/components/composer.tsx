import type { TeammateSummary } from "@open-bot/api";
import { insertMention, mentionedIds, mentionOptions, mentionQuery } from "@open-bot/chat-core";
import { safe } from "@orpc/client";
import { useFocusEffect } from "expo-router";
import { ArrowUp, Mic, Plus, Square } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputSelectionChangeEvent,
} from "react-native";
import { OfflineLine } from "@/components/offline-line";
import { Text } from "@/components/text";
import { api } from "@/lib/api";
import { useDictation } from "@/features/chat/dictation";
import { readDraft, writeDraft } from "@/features/chat/drafts";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { useOnline } from "@/lib/network";
import { OutboxError } from "@/lib/outbox";
import { queueMessage } from "@/features/chat/outbox/use-outbox";
import { useAttachments } from "@/features/chat/use-attachments";
import { fonts, radius, space, useColors } from "@/theme";
import { mix } from "@/theme/mix";
import { PickSheet } from "@/features/files/components/pick-sheet";
import { AttachmentChip } from "./attachment-chip";
import { MentionMenu } from "./mention-menu";

/**
 * Where you write to a teammate: text (Markdown), dictation, files and photos, and @mentions in
 * a group. Sending puts the message in the outbox (`lib/outbox.ts`), which shows it in the chat
 * at once and sends it, in order, now or once you're back online; files picked offline go with
 * it. While a teammate is working, an empty box stops them, and what you send joins what
 * they're doing when it arrives.
 */
export function Composer({
  chatId,
  placeholder,
  members,
  isGroup,
  activeRun,
  canStop = true,
  onSent,
}: {
  chatId: string;
  placeholder: string;
  members: TeammateSummary[];
  isGroup: boolean;
  /** The reply being written right now, which Stop stops. */
  activeRun: { id: string; teammateName: string } | null;
  /**
   * False while the run waits on you (the request itself has Deny) or the computer is offline
   * (stopping needs it), so Stop only shows while they're actually working.
   */
  canStop?: boolean;
  /** The message is in the outbox, on its way. */
  onSent: () => void;
}) {
  const colors = useColors();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useOnline();

  // What you'd typed here before, unless you've started typing already.
  useEffect(() => {
    let current = true;
    void readDraft(chatId).then((draft) => {
      if (current && draft) setText((typed) => typed || draft);
    });
    return () => {
      current = false;
    };
  }, [chatId]);
  const edit = useCallback(
    (next: string) => {
      setText(next);
      writeDraft(chatId, next);
    },
    [chatId],
  );

  const dictation = useDictation({
    onText: (spoken) => {
      edit(spoken);
      setCaret(spoken.length);
    },
    onError: setError,
  });

  const cancelDictation = dictation.cancel;
  // A chat can stay mounted under another screen. Stop listening as soon as it loses focus.
  useFocusEffect(useCallback(() => cancelDictation, [cancelDictation]));

  const attaching = useAttachments(chatId, setError, online);
  const { files, uploading, failed, ready, waiting } = attaching;
  const hasContent = text.trim().length > 0 || ready.length > 0 || waiting.length > 0;
  const canSend = hasContent && !uploading && !failed && !sending;

  async function send() {
    if (!canSend) return;
    if (dictation.listening) dictation.stop();
    const written = text;
    const carried = [...ready, ...waiting];
    // The box empties at once; the message shows in the chat while it's kept and sent.
    setSending(true);
    setError(null);
    edit("");
    setCaret(0);
    try {
      await queueMessage({
        chatId,
        text: written.trim(),
        mentions: isGroup ? mentionedIds(written, members) : [],
        attachments: ready.map((pending) => pending.attachment!),
        files: waiting.map((pending) => pending.file),
      });
    } catch (problem) {
      // Not kept: what you wrote comes back, unless you've started something else.
      setText((typed) => {
        if (typed) return typed;
        writeDraft(chatId, written);
        return written;
      });
      setError(problem instanceof OutboxError ? problem.message : "Couldn't keep this message.");
      return;
    } finally {
      setSending(false);
    }
    haptics.press();
    attaching.clearSent(carried);
    onSent();
  }

  async function stop() {
    if (!activeRun) return;
    setStopping(true);
    setError(null);
    haptics.warning();
    const result = await safe(api.runs.cancel({ runId: activeRun.id }));
    setStopping(false);
    if (result.error) setError(errorMessage(result.error, "Couldn't stop them."));
  }

  // @mentions: what's being typed after an @, and who it could be.
  const query = isGroup ? mentionQuery(text, caret) : null;
  const options = query !== null ? mentionOptions(members, query) : [];

  const action: "send" | "mic" | "listening" = dictation.listening
    ? "listening"
    : hasContent || uploading || files.length > 0
      ? "send"
      : "mic";
  // Dictation stays at hand while a teammate works; Stop sits beside it (it needs a connection).
  const showStop = Boolean(activeRun) && canStop && online && action === "mic";

  return (
    <View style={{ gap: space(1.5) }}>
      {!online && (
        <OfflineLine
          text="You're offline. What you send goes once you're back."
          style={{ paddingHorizontal: space(1) }}
          testID="composer-offline"
        />
      )}
      {error && (
        <Text
          variant="small"
          style={{ color: colors.destructive, paddingHorizontal: space(1) }}
          accessibilityRole="alert"
        >
          {error}
        </Text>
      )}
      {options.length > 0 && (
        <MentionMenu
          options={options}
          onPick={(member) => {
            const next = insertMention(text, caret, member);
            edit(next.text);
            setCaret(next.caret);
            input.current?.setSelection(next.caret, next.caret);
          }}
        />
      )}
      {files.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.chips}
        >
          {files.map((pending) => (
            <AttachmentChip
              key={pending.key}
              pending={pending}
              onRemove={() => attaching.remove(pending)}
              onRetry={() => attaching.retry(pending)}
            />
          ))}
        </ScrollView>
      )}
      <View style={[styles.box, { backgroundColor: colors.surface, borderColor: colors.input }]}>
        <Pressable
          onPress={() => setAttachOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Attach"
          android_ripple={{ color: colors.muted, borderless: true, radius: 22 }}
          hitSlop={4}
          style={styles.side}
          testID="attach"
        >
          <Plus size={23} color={colors.foreground} />
        </Pressable>
        <TextInput
          ref={input}
          value={text}
          onChangeText={edit}
          onSelectionChange={(event: TextInputSelectionChangeEvent) =>
            setCaret(event.nativeEvent.selection.end)
          }
          placeholder={dictation.listening ? "Listening…" : placeholder}
          placeholderTextColor={colors.mutedForeground}
          multiline
          style={[styles.input, { color: colors.foreground }]}
          cursorColor={colors.foreground}
          selectionColor={colors.input}
          textAlignVertical="center"
          testID="composer-input"
        />
        {action === "send" ? (
          <Pressable
            onPress={() => void send()}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityLabel={uploading ? "Waiting for files to upload" : "Send"}
            style={[
              styles.send,
              { backgroundColor: colors.primary, opacity: canSend || sending ? 1 : 0.35 },
            ]}
            testID="send"
          >
            {sending ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <ArrowUp size={18} color={colors.primaryForeground} strokeWidth={2.25} />
            )}
          </Pressable>
        ) : (
          <Pressable
            onPress={() => (dictation.listening ? dictation.stop() : void dictation.start(text))}
            accessibilityRole="button"
            accessibilityLabel={dictation.listening ? "Stop dictating" : "Dictate"}
            accessibilityState={{ selected: dictation.listening }}
            style={[
              styles.send,
              dictation.listening && { backgroundColor: mix(colors.live, colors.surface, 0.14) },
            ]}
            testID="dictate"
          >
            <Mic size={21} color={dictation.listening ? colors.live : colors.mutedForeground} />
          </Pressable>
        )}
        {showStop && (
          <Pressable
            onPress={() => void stop()}
            disabled={stopping}
            accessibilityRole="button"
            accessibilityLabel={`Stop ${activeRun?.teammateName ?? "your teammate"}`}
            style={[styles.send, { backgroundColor: colors.primary }]}
            testID="stop-run"
          >
            {stopping ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <Square size={13} color={colors.primaryForeground} fill={colors.primaryForeground} />
            )}
          </Pressable>
        )}
      </View>
      <PickSheet
        testID="attach-sheet"
        open={attachOpen}
        onClose={() => setAttachOpen(false)}
        onPick={(source) => {
          setAttachOpen(false);
          void attaching.pick(source);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderWidth: 1,
    borderRadius: radius.xl + 6,
    paddingLeft: space(1),
    paddingRight: space(1.5),
    paddingVertical: space(1.5),
    gap: space(1),
  },
  side: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  input: {
    flex: 1,
    fontFamily: fonts.sans,
    fontSize: 15,
    lineHeight: 21,
    maxHeight: 140,
    minHeight: 40,
    paddingTop: 9,
    paddingBottom: 9,
  },
  send: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  chips: { gap: space(2), paddingHorizontal: space(0.5) },
});
