import { AlertCircle, Clock } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/text";
import type { UnsentSummary } from "@/features/chat/outbox/pending";
import { space, useColors } from "@/theme";

/** What a chat row says while the phone has messages for that chat it hasn't sent. */
export function unsentLabel(unsent: UnsentSummary): string {
  const count = unsent.count === 1 ? "1 message" : `${unsent.count} messages`;
  return unsent.failed ? `${count} not sent` : `${count} waiting to send`;
}

/**
 * A chat row's second line while it has unsent messages: what you wrote last, after a clock (or
 * a warning, when one was refused and needs you).
 */
export function UnsentLine({ unsent }: { unsent: UnsentSummary }) {
  const colors = useColors();
  const tone = unsent.failed ? colors.destructive : colors.mutedForeground;
  const Icon = unsent.failed ? AlertCircle : Clock;
  const words = unsent.latest.text || unsent.latest.files[0]?.name || "Files";
  return (
    <View style={styles.line} testID={unsent.failed ? "chat-not-sent" : "chat-unsent"}>
      <Icon size={13} color={tone} />
      <Text
        variant="small"
        numberOfLines={1}
        style={{ flex: 1, fontSize: 14, lineHeight: 19, color: tone }}
      >
        {unsent.failed ? `Not sent: ${words}` : `You: ${words}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1.5) },
});
