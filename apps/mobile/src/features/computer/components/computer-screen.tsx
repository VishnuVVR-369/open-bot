import type { ScreenView } from "@open-bot/api";
import { router } from "expo-router";
import { ChevronRight, CloudOff, Monitor } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { TeammateAvatar, StatusLine } from "@/features/teammates/components/teammate-avatar";
import { Button } from "@/components/button";
import { LastFrames } from "@/features/computer/components/last-frames";
import { ScreenCard, type ScreenAction } from "@/features/computer/components/screen-card";
import { ConnectionNotice } from "@/features/computer/components/connection-notice";
import { PathChip } from "@/features/computer/components/path-chip";
import { FolderLink } from "@/features/files/components/file-rows";
import { ListRow, Separator } from "@/components/list-row";
import { Card, Section } from "@/components/section";
import { Empty, LoadError, Loading } from "@/components/states";
import { OfflineLine } from "@/components/offline-line";
import { Text } from "@/components/text";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { useOnline } from "@/lib/network";
import { queryClient, queryKeys } from "@/lib/query";
import { useScreens } from "@/features/computer/hooks";
import { screenHref, screenState, sortScreens } from "@/features/computer/screens";
import { useSafeBottom } from "@/lib/use-safe-bottom";
import { radius, space, useColors } from "@/theme";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

/** The computer is away: say so once, in words you can act on, instead of on every screen. */
function OfflineBanner({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[styles.banner, { backgroundColor: colors.surface, borderColor: colors.border }]}
      accessibilityLiveRegion="polite"
      testID="computer-offline"
    >
      <View style={styles.bannerHead}>
        <View style={[styles.bannerIcon, { backgroundColor: colors.subtle }]}>
          <CloudOff size={20} color={colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="heading">Your computer is offline</Text>
          <Text variant="small" muted>
            Teammates pause computer work until it&apos;s back. Chats and approvals still work.
          </Text>
        </View>
      </View>
      <Button
        title="Check again"
        variant="outline"
        busy={retrying}
        onPress={onRetry}
        testID="computer-retry"
      />
    </View>
  );
}

/**
 * An offline screen, as one quiet row: whose it is and their status in the same words as Home.
 * The banner above says why everyone is paused; a teammate waiting for you still says so, in amber.
 */
function OfflineRow({ screen, first }: { screen: ScreenView; first: boolean }) {
  const colors = useColors();
  const request = screen.requests[0];
  return (
    <>
      {!first && <Separator inset={space(4) + 36 + space(3)} />}
      <ListRow
        onPress={() => router.push(screenHref(screen.id, request?.id))}
        leading={
          <TeammateAvatar
            name={screen.teammate.name}
            color={screen.teammate.color}
            emoji={screen.teammate.emoji}
            size="md"
          />
        }
        title={screen.teammate.name}
        subtitle={
          request ? (
            <StatusLine activity="waiting" waitingFor="takeover" testID="screen-needs-you" />
          ) : (
            <StatusLine activity="paused" testID="screen-paused" />
          )
        }
        aside={<ChevronRight size={18} color={colors.mutedForeground} />}
        testID={`screen-${screen.id}`}
      />
    </>
  );
}

export default function Computer() {
  const colors = useColors();
  const bottom = useSafeBottom({ tabs: true });
  const screens = useScreens();
  const { refreshing, onRefresh } = usePullToRefresh(() =>
    Promise.all([screens.refetch(), queryClient.invalidateQueries({ queryKey: queryKeys.egress })]),
  );
  // What each screen is in the middle of, so waking one doesn't hold up the others.
  const [pending, setPending] = useState<Record<string, ScreenAction>>({});
  const online = useOnline();
  const { live, offline } = useMemo(() => {
    const sorted = sortScreens(screens.data ?? []);
    const isOffline = (screen: ScreenView) => screenState(screen).kind === "offline";
    return {
      live: sorted.filter((screen) => !isOffline(screen)),
      offline: sorted.filter(isOffline),
    };
  }, [screens.data]);

  async function act(screenId: string, action: ScreenAction) {
    if (action === "watch" || action === "open") {
      router.push(screenHref(screenId));
      return;
    }
    // Waking and taking over act on the computer now: offline, they wait for you, not in a queue.
    if (!online) return;
    if (action === "take-over") haptics.press();
    setPending((current) => ({ ...current, [screenId]: action }));
    try {
      if (action === "wake") await api.screens.wake({ screenId });
      else await api.screens.takeOver({ screenId });
      await Promise.all([
        screens.refetch(),
        queryClient.invalidateQueries({ queryKey: queryKeys.home }),
      ]);
      // Taking over is for using the screen, so go straight to it.
      if (action === "take-over") router.push(screenHref(screenId));
    } catch (e) {
      haptics.error();
      Alert.alert("Couldn't change the screen", errorMessage(e));
    } finally {
      setPending(({ [screenId]: _done, ...rest }) => rest);
    }
  }

  if (screens.isLoading) return <Loading />;
  if (screens.error && !screens.data)
    return <LoadError error={screens.error} onRetry={() => void screens.refetch()} />;
  const allOffline = live.length === 0 && offline.length > 0;
  return (
    <ScrollView
      testID="screens-list"
      contentContainerStyle={[styles.list, { paddingBottom: bottom }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void onRefresh()}
          colors={[colors.foreground]}
          progressBackgroundColor={colors.surface}
        />
      }
    >
      <ConnectionNotice />
      {!online && live.length > 0 && (
        <OfflineLine text="You're offline. Wake or take over a screen once you're back." />
      )}
      {live.length === 0 && offline.length === 0 && (
        <Empty
          icon={<Monitor size={28} color={colors.mutedForeground} />}
          title="No screens yet"
          body="Every teammate gets their own screen on the shared computer."
        />
      )}
      {allOffline && <OfflineBanner onRetry={() => void onRefresh()} retrying={refreshing} />}
      {!allOffline && <PathChip />}
      {live.map((screen) => (
        <ScreenCard
          key={screen.id}
          screen={screen}
          busy={pending[screen.id] ?? null}
          offline={!online}
          onOpen={() => router.push(screenHref(screen.id))}
          onAction={(action) => void act(screen.id, action)}
        />
      ))}
      {offline.length > 0 && (
        // With nothing live, the banner already says why; the rows only list whose screens.
        <Section title={allOffline ? "Screens" : "Offline"}>
          <Card>
            {offline.map((screen, index) => (
              <OfflineRow key={screen.id} screen={screen} first={index === 0} />
            ))}
          </Card>
        </Section>
      )}
      {allOffline && offline.some((screen) => screen.lastFrame) && (
        <Section title="Last seen">
          <LastFrames screens={offline} />
        </Section>
      )}
      <Section title="Files">
        <Card>
          <FolderLink
            title="Browse files"
            subtitle="Upload, save and share what teammates keep on the computer"
            onPress={() => router.push("/files")}
            testID="computer-files"
          />
        </Card>
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, padding: space(4), paddingTop: space(2), gap: space(4) },
  banner: {
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderRadius: radius.xl + 2,
    padding: space(4),
    gap: space(4),
  },
  bannerHead: { flexDirection: "row", alignItems: "flex-start", gap: space(3) },
  bannerIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.lg + 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
