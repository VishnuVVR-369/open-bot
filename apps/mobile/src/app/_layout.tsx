import { QueryClientProvider } from "@tanstack/react-query";
import {
  DarkTheme,
  DefaultTheme,
  SplashScreen,
  Stack,
  ThemeProvider,
  usePathname,
  type Theme,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo } from "react";
import { useColorScheme } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LockScreen } from "@/components/lock-screen";
import { ComputerAccess } from "@/features/computer/computer-access";
import { authClient } from "@/lib/auth";
import { useAppLock } from "@/lib/lock";
import { usePendingRevokes } from "@/lib/phone-egress";
import { loadPreferences } from "@/lib/preferences";
import { useTrackPresence } from "@/lib/presence";
import { queryClient, setUnauthorizedHandler } from "@/lib/query";
import { RealtimeProvider } from "@/lib/realtime";
import { sessionGone, useSignOutWhenSessionEnds } from "@/lib/session";
import { useCheckVersionOnReturn, useVersionMismatch } from "@/lib/use-version-check";
import { useOutboxSender } from "@/features/chat/outbox/use-outbox";
import { useIncomingShares } from "@/features/chat/share-inbox";
import { usePushNotifications } from "@/push/register";
import { fonts, useColors } from "@/theme";

void SplashScreen.preventAutoHideAsync();
// The saved theme applies before the splash screen hides, so the app never flashes the other one.
void loadPreferences();

// A screen opened straight from a link or a notification still has the tabs behind it to go back to.
export const unstable_settings = { anchor: "(tabs)" };

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function App() {
  const colors = useColors();
  const scheme = useColorScheme();
  const { data: session, isPending, error } = authClient.useSession();
  const signedIn = Boolean(session);
  // The server refuses this build (`lib/version-check.ts`): the update screen takes the app's
  // place, and nothing below talks to the server until the two match. You stay signed in, and
  // what you wrote and hadn't sent stays in the outbox. `running` switches off only what talks to
  // the server or opens a screen; what keeps your words or shows you something stays mounted and
  // holds itself back (notifications, the outbox).
  const refused = useVersionMismatch() !== null;
  // The update screen is in front until the navigator has left it. It goes back to the tabs
  // then, and drops a screen opened before that, so what opens a screen by itself waits for this.
  const updateScreen = usePathname() === "/update" || refused;
  useCheckVersionOnReturn(refused);
  const running = signedIn && !refused;
  const lock = useAppLock(isPending ? "pending" : signedIn ? "signedIn" : "signedOut");
  // Not `running`: a reply typed into a notification with the update screen in front still needs
  // its listener. The hook registers no token while the build is refused, and opens no screen
  // while the update screen is in front.
  usePushNotifications(session?.session.id ?? null, updateScreen);
  useSignOutWhenSessionEnds({ data: session, isPending, error });
  useTrackPresence(signedIn);
  // A phone connection that an offline sign-out couldn't revoke is revoked once back.
  usePendingRevokes(running);
  // Messages written offline (or not sent yet) go while you're signed in, in order. The sender
  // stops by itself the moment the server refuses this build, and keeps every message.
  useOutboxSender(session?.user.id ?? null);
  // Something shared from another app opens once you're signed in and past the lock.
  useIncomingShares(signedIn && !updateScreen && !lock.locked && !lock.checking);

  // Signed out elsewhere, or the session expired: back to sign-in, with nothing left behind.
  useEffect(() => setUnauthorizedHandler(() => void sessionGone()), []);
  useEffect(() => {
    if (!isPending && !lock.checking) void SplashScreen.hideAsync();
  }, [isPending, lock.checking]);

  const theme = useMemo<Theme>(() => {
    const base = scheme === "dark" ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.foreground,
        background: colors.background,
        card: colors.surface,
        text: colors.foreground,
        border: colors.border,
        notification: colors.live,
      },
    };
  }, [scheme, colors]);

  // Keep the navigator mounted while auth refreshes after sign-out or a passkey prompt.
  // The splash screen already covers the initial session and lock checks.
  return (
    <ThemeProvider value={theme}>
      <RealtimeProvider enabled={running} onSignedOut={() => void sessionGone()}>
        <ComputerAccess.Provider value={!lock.locked && !lock.checking}>
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: colors.background },
              headerTitleStyle: { fontFamily: fonts.heading, fontWeight: "600", fontSize: 18 },
              headerTintColor: colors.foreground,
              headerShadowVisible: false,
              contentStyle: { backgroundColor: colors.background },
            }}
          >
            <Stack.Protected guard={running}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="chats/[chatId]" options={{ title: "" }} />
              <Stack.Screen name="teammates/[teammateId]" options={{ title: "" }} />
              <Stack.Screen
                name="teammates/[teammateId]/edit"
                options={{ title: "Edit profile" }}
              />
              <Stack.Screen
                name="teammates/[teammateId]/duplicate"
                options={{ title: "Duplicate" }}
              />
              <Stack.Screen name="approvals/[approvalId]" options={{ title: "Approval" }} />
              <Stack.Screen name="screens/[screenId]" options={{ title: "Computer" }} />
              <Stack.Screen name="settings" options={{ title: "Settings" }} />
              <Stack.Screen name="new-chat" options={{ title: "New chat" }} />
              <Stack.Screen name="notifications" options={{ title: "Notifications" }} />
              <Stack.Screen name="search" options={{ title: "Search", animation: "fade" }} />
              <Stack.Screen name="file" options={{ title: "" }} />
              <Stack.Screen name="files/index" options={{ title: "Files" }} />
              <Stack.Screen name="approval-rules" options={{ title: "Always allowed" }} />
              <Stack.Screen name="phone-connection" options={{ title: "Phone connection" }} />
              <Stack.Screen name="notification-settings" options={{ title: "Notifications" }} />
              <Stack.Screen name="pages/[pageId]" options={{ title: "" }} />
              <Stack.Screen name="tasks/index" options={{ title: "Tasks" }} />
              <Stack.Screen name="tasks/new" options={{ title: "New task" }} />
              <Stack.Screen name="tasks/[taskId]" options={{ title: "Task" }} />
              <Stack.Screen name="automations/index" options={{ title: "Automations" }} />
              <Stack.Screen
                name="automations/[kind]/[automationId]/index"
                options={{ title: "" }}
              />
              <Stack.Screen
                name="automations/[kind]/[automationId]/edit"
                options={{ title: "Edit" }}
              />
              <Stack.Screen name="memory/index" options={{ title: "Memory" }} />
              <Stack.Screen name="memory/new" options={{ title: "New memory" }} />
              <Stack.Screen name="memory/lessons" options={{ title: "Lessons" }} />
              <Stack.Screen name="memory/[memoryId]/index" options={{ title: "Memory" }} />
              <Stack.Screen name="memory/[memoryId]/history" options={{ title: "History" }} />
              <Stack.Screen name="vault/index" options={{ title: "Vault" }} />
              <Stack.Screen name="vault/new" options={{ title: "" }} />
              <Stack.Screen name="vault/[itemId]" options={{ title: "" }} />
              <Stack.Screen name="vault/budget/[teammateId]" options={{ title: "Budget" }} />
              <Stack.Screen name="share" options={{ title: "Share with a teammate" }} />
            </Stack.Protected>
            <Stack.Protected guard={!signedIn && !refused}>
              <Stack.Screen name="sign-in" options={{ headerShown: false }} />
            </Stack.Protected>
            <Stack.Protected guard={refused}>
              <Stack.Screen name="update" options={{ headerShown: false }} />
            </Stack.Protected>
          </Stack>
        </ComputerAccess.Provider>
        {signedIn && lock.locked && <LockScreen onUnlock={() => void lock.unlock()} />}
      </RealtimeProvider>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
    </ThemeProvider>
  );
}
