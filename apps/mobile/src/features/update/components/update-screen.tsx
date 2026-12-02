import { mobileApiBehind, mobileApiMismatchWords } from "@open-bot/api";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppMark } from "@/components/app-mark";
import { Button } from "@/components/button";
import { Text } from "@/components/text";
import { askServerAgain, useVersionMismatch } from "@/lib/use-version-check";
import type { CheckOutcome } from "@/lib/version-check";
import { space, useColors } from "@/theme";

/** What Check again found, when it changed nothing on the screen. */
const STILL: Record<Exclude<CheckOutcome, "matched">, string> = {
  mismatched: "Still behind. Check again once the deploy has finished.",
  unreachable: "Couldn't reach open-bot. Check your connection.",
};

/**
 * In place of the app while the server refuses this build (`lib/version-check.ts`): which side to
 * update, in words, and the two numbers. The root layout shows it instead of every other screen.
 *
 * An older build has nothing to press: installing the new one starts the app afresh. A newer one
 * waits for the server, so it can ask again, once per press; either way the app asks by itself
 * each time you come back to it.
 */
export default function UpdateScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const mismatch = useVersionMismatch();
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<CheckOutcome | null>(null);
  // The two match again: the root layout is already swapping the app back in.
  if (!mismatch) return <View style={{ flex: 1, backgroundColor: colors.background }} />;
  const words = mobileApiMismatchWords(mismatch);
  const serverBehind = mobileApiBehind(mismatch) === "server";

  async function checkAgain() {
    setChecking(true);
    setFound(null);
    const outcome = await askServerAgain();
    setChecking(false);
    setFound(outcome);
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[
        styles.screen,
        {
          paddingTop: insets.top + space(6),
          paddingBottom: insets.bottom + space(6),
          paddingLeft: insets.left + space(6),
          paddingRight: insets.right + space(6),
        },
      ]}
      alwaysBounceVertical={false}
      testID="update-screen"
    >
      <View style={styles.middle}>
        <AppMark size={76} />
        <View style={styles.words}>
          <Text variant="title" style={styles.title} accessibilityRole="header">
            {words.title}
          </Text>
          {/* Balanced lines, so the last one never holds a single word. */}
          <Text muted textBreakStrategy="balanced" style={styles.body}>
            {words.body}
          </Text>
        </View>
      </View>
      <View style={styles.foot}>
        {serverBehind && found && found !== "matched" && (
          <Text variant="small" muted style={styles.found} accessibilityLiveRegion="polite">
            {STILL[found]}
          </Text>
        )}
        {/* Down where your thumb is. */}
        {serverBehind && (
          <Button
            title="Check again"
            onPress={() => void checkAgain()}
            busy={checking}
            style={styles.button}
            testID="check-again"
          />
        )}
        <Text variant="caption" muted style={styles.detail} testID="update-versions">
          {words.detail}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Grows to the screen's height, so the words sit in the middle and the foot at the bottom, and
  // scrolls when large text or a short screen leaves no room for both.
  screen: { flexGrow: 1 },
  middle: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space(6),
    paddingVertical: space(6),
  },
  words: { alignItems: "center", gap: space(2) },
  title: { fontSize: 26, lineHeight: 32, textAlign: "center" },
  body: { textAlign: "center", maxWidth: 300 },
  foot: { alignItems: "center", gap: space(4) },
  found: { textAlign: "center", maxWidth: 300 },
  button: { alignSelf: "stretch", minHeight: 52 },
  detail: { textAlign: "center" },
});
