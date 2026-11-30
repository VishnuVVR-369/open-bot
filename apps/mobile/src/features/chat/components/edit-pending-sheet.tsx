import type { TeammateSummary } from "@open-bot/api";
import { useEffect, useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";
import { Button } from "@/components/button";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { haptics } from "@/lib/haptics";
import { editMessage, OutboxError, type OutboxItem } from "@/lib/outbox";
import { editedMentions } from "@/features/chat/outbox/pending";
import { space, useColors } from "@/theme";

/**
 * Change the words of a message that hasn't started sending. It keeps its place in the chat and
 * its id. If sending starts while the sheet is open, the change is refused and the sheet says so.
 */
export function EditPendingSheet({
  open,
  onClose,
  item,
  members,
  isGroup,
}: {
  open: boolean;
  onClose: () => void;
  item: OutboxItem;
  members: TeammateSummary[];
  isGroup: boolean;
}) {
  const colors = useColors();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState(item.text);
  const [problem, setProblem] = useState<string | null>(null);

  // Each time it opens, from the words as they are now.
  useEffect(() => {
    if (!open) return;
    setText(item.text);
    setProblem(null);
  }, [open, item.text]);

  const hasFiles = item.attachments.length > 0 || item.files.length > 0;
  const canSave = (text.trim().length > 0 || hasFiles) && text !== item.text;

  const save = () => {
    if (!canSave) return;
    try {
      const changed = editMessage(item.clientId, {
        text,
        mentions: editedMentions(item, text, members, isGroup),
      });
      if (!changed) {
        setProblem("It started sending, so it can't change now.");
        return;
      }
    } catch (error) {
      setProblem(error instanceof OutboxError ? error.message : "Couldn't change it.");
      return;
    }
    haptics.press();
    onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Edit message"
      description="It hasn't been sent yet."
      focusOnShow={input}
      testID="pending-edit-sheet"
    >
      <View style={{ gap: space(3) }}>
        <TextField
          ref={input}
          value={text}
          onChangeText={setText}
          multiline
          accessibilityLabel="Message"
          testID="pending-edit-input"
        />
        {problem && (
          <Text variant="small" style={{ color: colors.destructive }} accessibilityRole="alert">
            {problem}
          </Text>
        )}
        <Button title="Save" onPress={save} disabled={!canSave} testID="pending-edit-save" />
      </View>
    </Sheet>
  );
}
