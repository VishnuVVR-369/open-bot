import { WifiOff } from "lucide-react-native";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Text } from "@/components/text";
import { space, useColors } from "@/theme";

/** One quiet line saying the phone is offline, and what that means here. */
export function OfflineLine({
  text,
  style,
  testID,
}: {
  text: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const colors = useColors();
  return (
    <View style={[styles.line, style]} accessibilityRole="text" testID={testID}>
      <WifiOff size={13} color={colors.mutedForeground} />
      <Text variant="caption" muted style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
});
