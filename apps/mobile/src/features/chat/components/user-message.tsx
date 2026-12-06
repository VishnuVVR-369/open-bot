import type { Attachment, MessageView } from "@open-bot/api";
import { fileKind, type ViaApp, viaWords } from "@open-bot/domain";
import { RotateCcw } from "lucide-react-native";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { FoldableText } from "@/features/chat/components/foldable-text";
import { FileChip } from "@/features/files/components/file-chip";
import { ImageThumb } from "@/features/files/components/image-thumb";
import { Text } from "@/components/text";
import { space, useColors } from "@/theme";

/** Your message: ink on the right, like the web (a softer grey in the dark). */
export const UserMessage = memo(function UserMessage({ message }: { message: MessageView }) {
  const colors = useColors();
  return (
    <View style={styles.wrap} testID="user-message">
      {message.redoOfRunId && (
        <View style={styles.row}>
          <RotateCcw size={12} color={colors.mutedForeground} />
          <Text variant="caption" muted>
            Asked to try again
          </Text>
        </View>
      )}
      <MessageFiles attachments={message.attachments} />
      <MessageBubble text={message.text} />
      {message.via && <ViaMark via={message.via} />}
    </View>
  );
});

/** "via ChatGPT", quietly under a message you sent from another app. */
export function ViaMark({ via }: { via: ViaApp }) {
  return (
    <Text variant="caption" muted style={styles.via} testID="message-via">
      {viaWords(via)}
    </Text>
  );
}

/** The files a message carries, on the computer: pictures as thumbnails, the rest by name. */
export function MessageFiles({ attachments }: { attachments: readonly Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <View style={styles.files}>
      {attachments.map((file) =>
        fileKind(file.name) === "image" ? (
          <ImageThumb key={file.path} path={file.path} name={file.name} />
        ) : (
          <FileChip key={file.path} path={file.path} name={file.name} />
        ),
      )}
    </View>
  );
}

/** Your words, in the ink bubble on the right. */
export function MessageBubble({ text }: { text: string }) {
  const colors = useColors();
  if (!text) return null;
  return (
    <View style={[styles.bubble, { backgroundColor: colors.bubble }]}>
      <FoldableText
        text={text}
        style={{ color: colors.bubbleForeground, fontSize: 15.5, lineHeight: 22 }}
        background={colors.bubble}
        foreground={colors.bubbleForeground}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "flex-end", gap: space(1.5) },
  row: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  // Close under the bubble it marks, as a quiet note.
  via: { marginTop: -space(0.5), paddingRight: space(1) },
  files: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: space(1.5) },
  bubble: {
    maxWidth: "85%",
    borderRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: space(4),
    paddingVertical: space(2.5),
  },
});
