import { EGRESS_OPTIONS, type EgressMode } from "@open-bot/domain";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Cable, ChevronRight, Route } from "lucide-react-native";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Separator } from "@/components/list-row";
import { Card, Section } from "@/components/section";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { ChoiceRow } from "@/features/settings/components/phone-connection-parts";
import { SETTINGS_INSET, SettingsRow } from "@/features/settings/components/settings-row";
import { useEgressStatus, useNativeEgress } from "@/features/settings/hooks";
import { changeEgressMode } from "@/features/settings/egress-mode";
import { phoneState } from "@/features/settings/phone-connection";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { useOnline } from "@/lib/network";
import { queryKeys } from "@/lib/query";
import { space, useColors } from "@/theme";

/**
 * Settings → Browsing: where teammates' browser goes online (for the whole account, as on the
 * web), and this phone's part in it.
 */
export function BrowsingSection() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const online = useOnline();
  const { height } = useWindowDimensions();
  const status = useEgressStatus();
  const phone = useNativeEgress();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<EgressMode | null>(null);
  const mode = status.data?.mode;
  const current = EGRESS_OPTIONS.find((option) => option.value === mode);

  async function choose(next: EgressMode) {
    setOpen(false);
    if (next === mode) return;
    haptics.tap();
    setSaving(next);
    const change = await changeEgressMode({
      current: mode,
      next,
      save: (value) => api.egress.setMode({ mode: value }),
      refresh: () => queryClient.invalidateQueries({ queryKey: queryKeys.egress }),
    });
    setSaving(null);
    if (change.outcome === "failed") {
      haptics.error();
      Alert.alert("Couldn't change where the browser goes online", errorMessage(change.error));
    }
  }

  return (
    <Section title="Browsing">
      <Card>
        <SettingsRow
          icon={(color) => <Route size={18} color={color} />}
          title="Where the browser goes online"
          subtitle={
            current?.label ??
            (status.error && !status.data ? errorMessage(status.error) : "Checking…")
          }
          busy={saving !== null}
          disabled={!status.data}
          onPress={() => setOpen(true)}
          aside={<ChevronRight size={18} color={colors.mutedForeground} />}
          testID="settings-egress-mode"
        />
        <Separator inset={SETTINGS_INSET} />
        <SettingsRow
          icon={(color) => <Cable size={18} color={color} />}
          title="Phone connection"
          subtitle={
            phone.status.paired
              ? phoneState(phone.status).label
              : "Let teammates browse through this phone when your Mac is offline"
          }
          onPress={() => router.push("/phone-connection")}
          aside={<ChevronRight size={18} color={colors.mutedForeground} />}
          testID="settings-phone-connection"
        />
      </Card>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Where the browser goes online"
        description="Websites often block cloud computers. Teammates' browser can go online through your Mac or your phone instead. This applies everywhere you use open-bot."
        testID="egress-mode-sheet"
      >
        {/* With large text it's taller than the screen: the choices scroll under the title. */}
        <ScrollView style={{ maxHeight: height * 0.6 }} bounces={false}>
          {EGRESS_OPTIONS.map((option, index) => (
            <View key={option.value}>
              {index > 0 && <Separator inset={SHEET_INSET + 20 + space(3)} />}
              <ChoiceRow
                title={option.label}
                description={option.description}
                checked={mode === option.value}
                disabled={!online}
                onPress={() => void choose(option.value)}
                inset={SHEET_INSET}
                testID={`egress-mode-${option.value}`}
              />
            </View>
          ))}
          <Text variant="small" muted style={styles.note}>
            {online
              ? "Some sites ask teammates to sign in again when browsing moves between your Mac, your phone and the cloud. If one of yours does, choose Only through my devices."
              : "You're offline. You can change this once you're back."}
          </Text>
        </ScrollView>
      </Sheet>
    </Section>
  );
}

/** A sheet's side padding, so the choices line up with its title. */
const SHEET_INSET = space(5);

const styles = StyleSheet.create({
  note: { paddingHorizontal: SHEET_INSET, paddingTop: space(2), paddingBottom: space(2) },
});
