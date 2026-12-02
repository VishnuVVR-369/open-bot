import type { TeammateSummary } from "@open-bot/api";
import { type Area, areaSuggestions, lastGlyph, MAX_AREAS } from "@open-bot/domain";
import { Plus } from "lucide-react-native";
import { useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, View, type TextInputInstance } from "react-native";
import { Button } from "@/components/button";
import { Section } from "@/components/section";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { haptics } from "@/lib/haptics";
import { useOnline } from "@/lib/network";
import { radius, space, useColors } from "@/theme";
import { confirmRemoveArea, moveToArea, saveArea } from "../areas";
import { useAreas } from "../hooks";

/**
 * Which area of life a teammate is listed under, as on the web: tap one to move them, or None.
 * Hold an area to rename or delete it. Needs the phone online.
 */
export function AreaSection({
  teammate,
  team,
}: {
  teammate: TeammateSummary;
  team: readonly TeammateSummary[];
}) {
  const colors = useColors();
  const online = useOnline();
  const { data: areas } = useAreas();
  // Editing an area (`area`), adding one (`area` null), or neither.
  const [sheet, setSheet] = useState<{ area: Area | null } | null>(null);
  // A server from before areas has none, and no way to add one.
  if (!areas || teammate.areaId === undefined) return null;
  const current = areas.some((area) => area.id === teammate.areaId) ? teammate.areaId : null;
  const options: (Area | { id: null; name: string; emoji: string })[] = [
    { id: null, name: "None", emoji: "" },
    ...areas,
  ];
  return (
    <Section title="Area">
      <View style={styles.chips}>
        {options.map((area) => {
          const selected = current === area.id;
          return (
            <Pressable
              key={area.id ?? "none"}
              onPress={() => {
                if (!selected) void moveToArea(teammate, area.id);
              }}
              onLongPress={
                area.id
                  ? () => {
                      haptics.press();
                      Alert.alert(area.name, undefined, [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Delete",
                          style: "destructive",
                          onPress: () =>
                            confirmRemoveArea(
                              area,
                              team.filter((entry) => entry.areaId === area.id).length,
                            ),
                        },
                        { text: "Rename", onPress: () => setSheet({ area }) },
                      ]);
                    }
                  : undefined
              }
              disabled={!online}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: !online }}
              accessibilityHint={area.id ? "Hold to rename or delete the area" : undefined}
              style={[
                styles.chip,
                selected
                  ? { backgroundColor: colors.primary, borderColor: colors.primary }
                  : { backgroundColor: colors.surface, borderColor: colors.border },
                !online && { opacity: 0.5 },
              ]}
              testID={`area-chip-${area.name}`}
            >
              <Text
                variant="small"
                style={{
                  fontWeight: "500",
                  color: selected ? colors.primaryForeground : colors.foreground,
                }}
              >
                {area.emoji ? `${area.emoji} ${area.name}` : area.name}
              </Text>
            </Pressable>
          );
        })}
        {areas.length < MAX_AREAS && (
          <Pressable
            onPress={() => {
              haptics.tap();
              setSheet({ area: null });
            }}
            disabled={!online}
            accessibilityRole="button"
            style={[
              styles.chip,
              styles.add,
              { borderColor: colors.input },
              !online && { opacity: 0.5 },
            ]}
            testID="area-new"
          >
            <Plus size={15} color={colors.mutedForeground} />
            <Text variant="small" muted style={{ fontWeight: "500" }}>
              New area
            </Text>
          </Pressable>
        )}
      </View>
      <Text variant="caption" muted style={styles.inset}>
        {online
          ? "Areas only group your teammates in lists. Hold one to rename or delete it."
          : "You're offline. You can change this once you're back."}
      </Text>
      <AreaSheet
        open={sheet !== null}
        area={sheet?.area ?? null}
        areas={areas}
        onClose={() => setSheet(null)}
        // A new area made from here is the one you meant this teammate for.
        onCreated={(areaId) => void moveToArea(teammate, areaId)}
      />
    </Section>
  );
}

/** A new area from a suggestion or your own words, or renaming one (`area`). */
function AreaSheet({
  open,
  area,
  areas,
  onClose,
  onCreated,
}: {
  open: boolean;
  area: Area | null;
  areas: readonly Area[];
  onClose: () => void;
  onCreated: (areaId: string) => void;
}) {
  const colors = useColors();
  const nameField = useRef<TextInputInstance>(null);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  // Each opening starts from the area as it is now.
  if (open !== opened) {
    setOpened(open);
    if (open) {
      setName(area?.name ?? "");
      setEmoji(area?.emoji ?? "");
      setProblem(null);
    }
  }
  const suggestions = area ? [] : areaSuggestions(areas);
  const save = async () => {
    setBusy(true);
    const result = await saveArea({ name: name.trim(), emoji }, area?.id);
    setBusy(false);
    if ("error" in result) {
      haptics.error();
      setProblem(result.error);
      return;
    }
    haptics.success();
    onClose();
    if (!area) onCreated(result.areaId);
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={area ? `Rename ${area.name}` : "New area"}
      description={
        area
          ? "Its teammates stay in it."
          : "Group teammates by the part of your life they help with."
      }
      focusOnShow={nameField}
      testID="area-sheet"
    >
      <View style={styles.form}>
        {suggestions.length > 0 && (
          <View style={styles.chips}>
            {suggestions.map((suggestion) => {
              const picked = name === suggestion.name && emoji === suggestion.emoji;
              return (
                <Pressable
                  key={suggestion.name}
                  onPress={() => {
                    haptics.tap();
                    setName(suggestion.name);
                    setEmoji(suggestion.emoji);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: picked }}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: picked ? colors.subtle : colors.surface,
                      borderColor: picked ? colors.foreground : colors.border,
                    },
                  ]}
                >
                  <Text variant="small" style={{ fontWeight: "500" }}>
                    {`${suggestion.emoji} ${suggestion.name}`}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={styles.fields}>
          <TextField
            value={emoji}
            onChangeText={(text) => setEmoji(lastGlyph(text))}
            accessibilityLabel="Emoji"
            style={styles.emojiBox}
            inputStyle={styles.emoji}
            allowFontScaling={false}
            textAlign="center"
            selectTextOnFocus
            testID="area-emoji"
          />
          <TextField
            ref={nameField}
            value={name}
            onChangeText={setName}
            maxLength={30}
            placeholder="Side projects"
            accessibilityLabel="Name"
            returnKeyType="done"
            onSubmitEditing={() => {
              if (name.trim() && !busy) void save();
            }}
            style={{ flex: 1 }}
            testID="area-name"
          />
        </View>
        {problem && (
          <Text variant="small" style={{ color: colors.destructive }}>
            {problem}
          </Text>
        )}
        <Button
          title={area ? "Save" : "Add area"}
          onPress={() => void save()}
          disabled={!name.trim()}
          busy={busy}
          testID="area-save"
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  chip: {
    minHeight: 36,
    paddingHorizontal: space(3),
    borderRadius: radius.full,
    borderWidth: 1,
    justifyContent: "center",
  },
  add: { flexDirection: "row", alignItems: "center", gap: space(1.5), borderStyle: "dashed" },
  inset: { paddingHorizontal: space(1) },
  form: { gap: space(4), paddingHorizontal: space(5), paddingTop: space(2) },
  fields: { flexDirection: "row", alignItems: "center", gap: space(3) },
  emojiBox: { width: 56, flexGrow: 0, flexShrink: 0 },
  emoji: { fontSize: 22, paddingHorizontal: 0 },
});
