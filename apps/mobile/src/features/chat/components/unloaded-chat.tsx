import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { PendingMessage } from "@/features/chat/outbox/pending";
import { space } from "@/theme";
import { PendingMessageView } from "./pending-message";

/**
 * A chat that can't be shown (offline since the app opened, or archived), with what you wrote
 * for it and haven't sent under the reason, where the conversation would end. Those messages
 * stay yours to retry or delete; their words can change only in the chat itself, which knows who
 * a name in them means.
 */
export function UnloadedChat({
  notice,
  pending,
}: {
  notice: ReactNode;
  pending: readonly PendingMessage[];
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space(4) }]}
      testID="unloaded-chat"
    >
      <View style={styles.notice}>{notice}</View>
      <View style={styles.pending}>
        {pending.map((entry) => (
          <PendingMessageView
            key={entry.item.clientId}
            pending={entry}
            members={[]}
            isGroup={false}
            editable={false}
          />
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: space(4) },
  notice: { flexGrow: 1 },
  pending: { gap: space(6) },
});
