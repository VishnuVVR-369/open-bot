import notifee from "@notifee/react-native";
import { safe } from "@orpc/client";
import {
  BellOff,
  BellRing,
  Cable,
  ChevronRight,
  Hand,
  LoaderCircle,
  MessageSquare,
  ShieldCheck,
} from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { PermissionsAndroid, ScrollView, StyleSheet, View } from "react-native";
import { Separator } from "@/components/list-row";
import { Card, Section } from "@/components/section";
import { Text } from "@/components/text";
import { Notice } from "@/features/settings/components/phone-connection-parts";
import { SETTINGS_INSET, SettingsRow } from "@/features/settings/components/settings-row";
import { notificationsPermitted, useNotificationAccess } from "@/features/settings/hooks";
import { needsYou, turnOnNotifications } from "@/features/settings/notification-settings";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { useSafeBottom } from "@/lib/use-safe-bottom";
import { hasFirebase } from "@/push/firebase";
import { CHANNELS, type ChannelId } from "@/push/payload";
import { space, useColors } from "@/theme";

const ICONS: Record<ChannelId, (color: string) => ReactNode> = {
  approvals: (color) => <ShieldCheck size={18} color={color} />,
  asking: (color) => <Hand size={18} color={color} />,
  messages: (color) => <MessageSquare size={18} color={color} />,
  running: (color) => <LoaderCircle size={18} color={color} />,
  connection: (color) => <Cable size={18} color={color} />,
};

/** Opens Android's settings for one channel, or for the app's notifications without one. */
async function openAndroidSettings(channel?: ChannelId) {
  try {
    await notifee.openNotificationSettings(channel);
  } catch (error) {
    console.warn("couldn't open notification settings", error);
  }
}

/**
 * Settings → Notifications: each kind of notification this phone gets, on or off, and a test
 * push. Android owns these switches, so each row opens its page in Android's settings; the screen
 * reads them again when you come back.
 */
export default function NotificationSettings() {
  const colors = useColors();
  const bottom = useSafeBottom();
  const { access, refresh } = useNotificationAccess();
  const [turningOn, setTurningOn] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  async function sendTest() {
    setTesting(true);
    setTestResult(null);
    const result = await safe(api.push.test());
    setTesting(false);
    if (result.error) haptics.error();
    setTestResult(
      result.error
        ? errorMessage(result.error)
        : result.data.sent === 0
          ? "No device is set up for notifications yet."
          : `Sent to ${result.data.sent} ${result.data.sent === 1 ? "device" : "devices"}.`,
    );
  }

  async function turnOn() {
    haptics.tap();
    setTurningOn(true);
    try {
      const on = await turnOnNotifications({
        request: () =>
          PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS),
        permitted: notificationsPermitted,
        openSettings: () => openAndroidSettings(),
      });
      if (on) haptics.success();
    } catch (error) {
      console.warn("couldn't turn on notifications", error);
    } finally {
      setTurningOn(false);
      refresh();
    }
  }

  const blocked = access !== null && !access.permission;
  const messagesOff = blocked || (access?.off.has("messages") ?? false);

  return (
    <ScrollView
      contentContainerStyle={[styles.content, { paddingBottom: bottom }]}
      testID="notification-settings"
    >
      {blocked ? (
        <Notice
          icon={(color) => <BellOff size={18} color={color} />}
          title="Notifications are off for open-bot"
          body="Approvals, requests to take over and replies don't reach this phone. A teammate that asks waits until you open the app."
          action="Turn on notifications"
          busy={turningOn}
          onAction={() => void turnOn()}
          testID="notifications-blocked"
        />
      ) : null}

      <Section title="On this phone">
        <Card>
          {CHANNELS.map((channel, index) => {
            // Nothing shows while the app may not notify, whatever the channel says.
            const on = access === null ? null : access.permission && !access.off.has(channel.id);
            const warn = on === false && needsYou(channel.id);
            return (
              <View key={channel.id}>
                {index > 0 && <Separator inset={SETTINGS_INSET} />}
                <SettingsRow
                  icon={ICONS[channel.id]}
                  title={channel.name}
                  subtitle={channel.about}
                  // While the app may not notify, a channel's page can't turn anything on.
                  onPress={() => {
                    haptics.tap();
                    void openAndroidSettings(blocked ? undefined : channel.id);
                  }}
                  accessibilityLabel={
                    on === null
                      ? `${channel.name}. ${channel.about}`
                      : `${channel.name}, ${on ? "on" : "off"}. ${channel.about}`
                  }
                  aside={
                    <View style={styles.aside}>
                      {on !== null && (
                        <Text
                          variant="small"
                          muted={!warn}
                          style={warn ? { color: colors.attentionInk } : undefined}
                          testID={`channel-${channel.id}-state`}
                        >
                          {on ? "On" : "Off"}
                        </Text>
                      )}
                      <ChevronRight size={18} color={colors.mutedForeground} />
                    </View>
                  }
                  testID={`channel-${channel.id}`}
                />
              </View>
            );
          })}
        </Card>
        <Text variant="small" muted style={styles.footnote}>
          Tap one to turn it on or off, or to change its sound, in Android&apos;s settings.
        </Text>
      </Section>

      <Section title="Test">
        <Card>
          {hasFirebase ? (
            <SettingsRow
              icon={(color) => <BellRing size={18} color={color} />}
              title="Send a test notification"
              subtitle={
                testResult ??
                (messagesOff
                  ? "It arrives as Messages and results, which is off here, so this phone won't show it"
                  : "Every phone and browser that gets notifications shows one")
              }
              busy={testing}
              onPress={() => void sendTest()}
              testID="test-notification"
            />
          ) : (
            <SettingsRow
              icon={(color) => <BellOff size={18} color={color} />}
              title="Phone alerts"
              subtitle="This build doesn't get approvals and replies as notifications. They show in the app and in the bell."
              testID="test-notification"
            />
          )}
        </Card>
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: space(4), gap: space(6) },
  aside: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  footnote: { paddingHorizontal: space(1), marginTop: -space(1) },
});
