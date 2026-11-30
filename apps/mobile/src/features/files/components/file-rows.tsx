import { fileKind } from "@open-bot/domain";
import { ChevronRight, EllipsisVertical, Folder, RotateCcw, X } from "lucide-react-native";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/text";
import { TeammateAvatar } from "@/features/teammates/components/teammate-avatar";
import { haptics } from "@/lib/haptics";
import { ago } from "@/lib/time";
import { radius, space, useColors } from "@/theme";
import type { FolderUpload } from "../folder-uploads";
import type { FolderEntry } from "../folders";
import { FILE_ICONS } from "./file-chip";

const KINDS = {
  image: "Image",
  pdf: "PDF",
  markdown: "Markdown",
  csv: "Table",
  text: "Text",
  other: "File",
} as const;

/** A teammate whose workspace a row is, drawn as their face. */
interface Owner {
  name: string;
  color: string;
  emoji: string;
}

/** The square on the left of a row: a folder, a file's kind, or the teammate whose workspace it is. */
function Tile({ name, isDirectory, owner }: { name: string; isDirectory: boolean; owner?: Owner }) {
  const colors = useColors();
  if (owner) return <TeammateAvatar {...owner} size="md" />;
  const Icon = isDirectory ? Folder : FILE_ICONS[fileKind(name)];
  return (
    <View style={[styles.tile, { backgroundColor: colors.subtle }]}>
      <Icon size={18} color={colors.foreground} />
    </View>
  );
}

/**
 * A file or folder in a listing: tap to open it (a folder, or the file in the viewer), and the
 * menu button, or holding the row, for what else you can do. A teammate's workspace shows them.
 */
export function EntryRow({
  entry,
  label,
  owner,
  first,
  busy,
  onOpen,
  onMenu,
}: {
  entry: FolderEntry;
  label: string;
  owner?: Owner;
  first: boolean;
  busy: boolean;
  onOpen: () => void;
  onMenu: () => void;
}) {
  const colors = useColors();
  const kind = entry.isDirectory ? "Folder" : KINDS[fileKind(entry.name)];
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onOpen();
      }}
      onLongPress={() => {
        haptics.press();
        onMenu();
      }}
      accessibilityRole="button"
      accessibilityLabel={entry.isDirectory ? `${label}, folder` : label}
      android_ripple={{ color: colors.muted }}
      style={[
        styles.row,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
      ]}
      testID={entry.isDirectory ? "folder-row" : "file-row"}
    >
      <Tile name={entry.name} isDirectory={entry.isDirectory} owner={owner} />
      <View style={styles.text}>
        {/* A long file name keeps its end, so its kind (.pdf, .csv) still shows. */}
        <Text
          variant="label"
          numberOfLines={1}
          ellipsizeMode={entry.isDirectory ? "tail" : "middle"}
        >
          {label}
        </Text>
        <Text variant="small" muted numberOfLines={1}>
          {entry.modifiedAt ? `${kind} · ${ago(entry.modifiedAt)}` : kind}
        </Text>
      </View>
      {busy ? (
        <View style={styles.button}>
          <ActivityIndicator size="small" color={colors.mutedForeground} />
        </View>
      ) : (
        <Pressable
          onPress={() => {
            haptics.tap();
            onMenu();
          }}
          accessibilityRole="button"
          accessibilityLabel={`Options for ${label}`}
          android_ripple={{ color: colors.muted, borderless: true, radius: 22 }}
          style={styles.button}
          testID="file-more"
        >
          <EllipsisVertical size={20} color={colors.mutedForeground} />
        </Pressable>
      )}
    </Pressable>
  );
}

function uploadLine(upload: FolderUpload): string {
  switch (upload.phase) {
    case "queued":
      return "Waiting to upload";
    case "uploading":
      return `Uploading · ${Math.round(upload.progress * 100)}%`;
    case "adding":
      return "Adding to the folder";
    case "done":
      return "Uploaded";
    case "failed":
      return upload.error ?? "Couldn't upload it.";
  }
}

/**
 * A file you're uploading here: how far it got, then Retry and Remove if it stopped. One being
 * sent can be cancelled; one being added to the folder finishes first.
 */
export function UploadRow({
  upload,
  first,
  onRetry,
  onDismiss,
}: {
  upload: FolderUpload;
  first: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const colors = useColors();
  const failed = upload.phase === "failed";
  const sending = upload.phase === "uploading" || upload.phase === "queued";
  return (
    <View
      style={[
        styles.row,
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
      ]}
      accessibilityLabel={`${upload.file.name}, ${uploadLine(upload)}`}
      testID={`upload-${upload.phase}`}
    >
      <Tile name={upload.file.name} isDirectory={false} />
      <View style={styles.text}>
        <Text variant="label" numberOfLines={1} ellipsizeMode="middle">
          {upload.file.name}
        </Text>
        <Text
          variant="small"
          muted={!failed}
          numberOfLines={2}
          style={failed ? { color: colors.destructive } : undefined}
        >
          {uploadLine(upload)}
        </Text>
        {sending && (
          <View style={[styles.track, { backgroundColor: colors.muted }]}>
            <View
              style={[
                styles.bar,
                {
                  backgroundColor: colors.foreground,
                  width: `${Math.max(2, upload.progress * 100)}%`,
                },
              ]}
            />
          </View>
        )}
      </View>
      {upload.phase === "adding" || upload.phase === "done" ? (
        <View style={styles.button}>
          {upload.phase === "adding" && (
            <ActivityIndicator size="small" color={colors.mutedForeground} />
          )}
        </View>
      ) : (
        <View style={styles.actions}>
          {failed && (
            <Pressable
              onPress={() => {
                haptics.tap();
                onRetry();
              }}
              accessibilityRole="button"
              accessibilityLabel={`Upload ${upload.file.name} again`}
              android_ripple={{ color: colors.muted, borderless: true, radius: 22 }}
              style={styles.button}
              testID="upload-retry"
            >
              <RotateCcw size={18} color={colors.foreground} />
            </Pressable>
          )}
          <Pressable
            onPress={() => {
              haptics.tap();
              onDismiss();
            }}
            accessibilityRole="button"
            accessibilityLabel={
              failed ? `Remove ${upload.file.name}` : `Cancel uploading ${upload.file.name}`
            }
            android_ripple={{ color: colors.muted, borderless: true, radius: 22 }}
            style={styles.button}
            testID="upload-dismiss"
          >
            <X size={18} color={colors.mutedForeground} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** A row that opens somewhere else, like Files from the Computer tab or a profile. */
export function FolderLink({
  title,
  subtitle,
  onPress,
  testID,
}: {
  title: string;
  subtitle: string;
  onPress: () => void;
  testID: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      accessibilityRole="button"
      android_ripple={{ color: colors.muted }}
      style={[styles.row, styles.link]}
      testID={testID}
    >
      <Tile name="" isDirectory />
      <View style={styles.text}>
        <Text variant="label" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="small" muted numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      <ChevronRight size={18} color={colors.mutedForeground} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(3),
    paddingLeft: space(4),
    // The buttons' own 48dp targets make the room on the right.
    paddingRight: space(1),
    paddingVertical: space(2.5),
    minHeight: 64,
  },
  link: { paddingRight: space(4) },
  tile: {
    width: 36,
    height: 36,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, gap: 2 },
  actions: { flexDirection: "row" },
  button: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  track: { height: 3, borderRadius: 2, overflow: "hidden", marginTop: space(1.5) },
  bar: { height: 3, borderRadius: 2 },
});
