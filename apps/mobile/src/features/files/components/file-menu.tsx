import {
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Share2,
  Trash2,
} from "lucide-react-native";
import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Sheet, SheetItem } from "@/components/sheet";
import { Text } from "@/components/text";
import { haptics } from "@/lib/haptics";
import { space, useColors } from "@/theme";

/** What the file menu can do with a file or folder. */
export type FileAction = "open" | "open-in-app" | "share" | "save" | "delete";

/**
 * What you can do with a file or folder on the computer: open it, share it to another app, keep
 * a copy in the phone's Downloads, or delete it. Delete is missing where the computer refuses it,
 * and `blocked` says why ("That's a teammate's workspace. Archive them first.").
 */
export function FileMenu({
  open,
  title,
  isDirectory,
  actions,
  blocked,
  onClose,
  onAction,
}: {
  open: boolean;
  title: string;
  isDirectory: boolean;
  actions: readonly FileAction[];
  blocked?: string | null;
  onClose: () => void;
  onAction: (action: FileAction) => void;
}) {
  const colors = useColors();
  const item = (action: FileAction, icon: ReactNode, label: string) =>
    actions.includes(action) && (
      <SheetItem
        key={action}
        icon={icon}
        label={label}
        destructive={action === "delete"}
        onPress={() => {
          onClose();
          onAction(action);
        }}
        testID={`file-menu-${action}`}
      />
    );
  return (
    <Sheet open={open} onClose={onClose} title={title} titleLines={2} testID="file-menu">
      {item(
        "open",
        isDirectory ? (
          <FolderOpen size={20} color={colors.foreground} />
        ) : (
          <Eye size={20} color={colors.foreground} />
        ),
        "Open",
      )}
      {item(
        "open-in-app",
        <ExternalLink size={20} color={colors.foreground} />,
        "Open in another app",
      )}
      {item("share", <Share2 size={20} color={colors.foreground} />, "Share")}
      {item("save", <Download size={20} color={colors.foreground} />, "Save to Downloads")}
      {item("delete", <Trash2 size={20} color={colors.destructive} />, "Delete")}
      {blocked ? (
        <Text variant="small" muted style={styles.blocked} testID="file-menu-blocked">
          {isDirectory ? "Can't be deleted. " : ""}
          {blocked}
        </Text>
      ) : null}
    </Sheet>
  );
}

/**
 * Where you are, from the top: each folder above this one, tappable, and this one last. It scrolls
 * sideways when deep, starting at the end so the current folder is in view.
 */
export function Crumbs({
  crumbs,
  onPress,
}: {
  crumbs: { path: string; label: string }[];
  onPress: (path: string) => void;
}) {
  const colors = useColors();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const last = crumbs.length - 1;
  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: false });
  }, [crumbs.length]);
  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.crumbs}
      onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      accessibilityRole="toolbar"
      accessibilityLabel="Folders above this one"
      testID="crumbs"
    >
      {crumbs.map((crumb, index) => (
        <View key={crumb.path} style={styles.crumbItem}>
          {index > 0 && <ChevronRight size={14} color={colors.mutedForeground} />}
          {index === last ? (
            <Text variant="small" style={styles.current} numberOfLines={1}>
              {crumb.label}
            </Text>
          ) : (
            <Pressable
              onPress={() => {
                haptics.tap();
                onPress(crumb.path);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Go to ${crumb.label}`}
              hitSlop={{ top: 10, bottom: 10 }}
              android_ripple={{ color: colors.muted }}
              style={styles.crumb}
              testID={`crumb-${index}`}
            >
              <Text variant="small" muted numberOfLines={1}>
                {crumb.label}
              </Text>
            </Pressable>
          )}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  blocked: { paddingHorizontal: space(5), paddingTop: space(2), paddingBottom: space(1) },
  crumbs: { alignItems: "center", paddingHorizontal: space(4), minHeight: 36 },
  crumbItem: { flexDirection: "row", alignItems: "center", gap: space(0.5) },
  crumb: { paddingHorizontal: space(1.5), paddingVertical: space(1.5), borderRadius: 8 },
  current: { paddingHorizontal: space(1.5), fontWeight: "600" },
});
