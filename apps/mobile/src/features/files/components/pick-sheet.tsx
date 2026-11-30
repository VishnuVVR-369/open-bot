import { Camera, FileUp, Image as ImageIcon } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { haptics } from "@/lib/haptics";
import type { PickSource } from "@/features/files/picked-files";
import { radius, space, useColors } from "@/theme";

const SOURCES = [
  { source: "camera", label: "Camera", Icon: Camera },
  { source: "photos", label: "Photos", Icon: ImageIcon },
  { source: "files", label: "Files", Icon: FileUp },
] as const;

/**
 * Where to pick files from on the phone: a new photo, your photos, or your files. A chat attaches
 * them; Files uploads them to a folder on the computer. `testID` names the sheet, and each choice
 * is `<testID>-camera`, `-photos` or `-files` with "-sheet" left off ("attach-sheet" has
 * "attach-files").
 */
export function PickSheet({
  open,
  onClose,
  onPick,
  title,
  testID,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (source: PickSource) => void;
  title?: string;
  testID: string;
}) {
  const colors = useColors();
  const prefix = testID.replace(/-sheet$/, "");
  return (
    <Sheet open={open} onClose={onClose} title={title} testID={testID}>
      <View style={styles.grid}>
        {SOURCES.map(({ source, label, Icon }) => (
          <Pressable
            key={source}
            onPress={() => {
              haptics.tap();
              onPick(source);
            }}
            accessibilityRole="button"
            accessibilityLabel={source === "camera" ? "Take a photo" : label}
            android_ripple={{ color: colors.muted }}
            style={[styles.tile, { backgroundColor: colors.subtle }]}
            testID={`${prefix}-${source}`}
          >
            <View style={[styles.icon, { backgroundColor: colors.surface }]}>
              <Icon size={22} color={colors.foreground} />
            </View>
            <Text variant="small" style={{ fontWeight: "500" }}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    gap: space(3),
    paddingHorizontal: space(5),
    paddingTop: space(1),
    paddingBottom: space(2),
  },
  tile: {
    flex: 1,
    alignItems: "center",
    gap: space(2),
    paddingVertical: space(4),
    borderRadius: radius.xl,
    overflow: "hidden",
  },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
});
