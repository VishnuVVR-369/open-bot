import { COMPUTER_PATHS } from "@open-bot/domain";
import { router, Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { CloudOff, FolderOpen, Upload } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Alert, FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { Button } from "@/components/button";
import { Empty, LoadError, Loading } from "@/components/states";
import { Text } from "@/components/text";
import { ComputerOfflineNotice } from "@/features/computer/components/connection-notice";
import { HeaderButton } from "@/features/home/components/header-actions";
import { useTeammates } from "@/features/teammates/hooks";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";
import { useSafeBottom } from "@/lib/use-safe-bottom";
import { fonts, radius, space, useColors } from "@/theme";
import { confirmDeleteEntry, saveEntry, shareEntry } from "../actions";
import { openInApp } from "../files";
import {
  canUploadTo,
  cantDelete,
  crumbs,
  folderFromParam,
  folderHref,
  folderLabel,
  isComputerAway,
  ROOT,
  sortEntries,
  stepsBackTo,
  workspaceOwner,
  type FolderEntry,
} from "../folders";
import { folderUploads, useFolder, useFolderUploads } from "../hooks";
import { pickFiles } from "../pick";
import { Crumbs, FileMenu, type FileAction } from "./file-menu";
import { EntryRow, UploadRow } from "./file-rows";
import { PickSheet } from "./pick-sheet";

/** The folder of teammates' workspaces, by its name in the top folder. */
const TEAMMATES_FOLDER = COMPUTER_PATHS.teammatesRoot.slice(ROOT.length + 1);

/** The most files one pick uploads, as a message attaches. */
const MAX_PICK = 20;

/** True once `active` has lasted `ms`, so a slow wake can say what's happening. */
function useLasting(active: boolean, ms: number) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    setLasting(false);
    if (!active) return;
    const timer = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return lasting;
}

/**
 * A folder's name in running text, set as the web sets it, so one that starts a sentence in
 * lowercase still reads as a name. Word joiners keep a path on one line.
 */
function FolderName({ name }: { name: string }) {
  return (
    <Text muted style={styles.code}>
      {name.replaceAll("/", "/\u2060")}
    </Text>
  );
}

/**
 * A folder on the computer, as the web's Files page shows it: folders, then files, with crumbs up
 * to the top. Open a file in the viewer; share, save or delete from its menu; upload into any
 * folder but the top. Each folder is its own screen, so Back goes up the way you came.
 */
export default function FilesScreen() {
  const colors = useColors();
  const bottom = useSafeBottom();
  const navigation = useNavigation();
  const path = folderFromParam(useLocalSearchParams<{ path?: string }>().path);
  const folder = useFolder(path);
  const uploads = useFolderUploads(path);
  const team = useTeammates().data ?? [];
  const [menu, setMenu] = useState<FolderEntry | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<Record<string, true>>({});
  const { refreshing, onRefresh } = usePullToRefresh(() => folder.refetch());
  const waking = useLasting(folder.isLoading, 3000);
  const entries = useMemo(() => sortEntries(folder.data?.entries ?? []), [folder.data]);
  const label = folderLabel(path, team);
  const uploadable = canUploadTo(path);

  // Files that arrived leave the uploads once the listing has them.
  useEffect(() => {
    if (folder.data)
      folderUploads.settle(path, new Set(folder.data.entries.map((entry) => entry.path)));
  }, [folder.data, path]);

  const owner = (entry: FolderEntry) =>
    entry.isDirectory && path === COMPUTER_PATHS.teammatesRoot
      ? workspaceOwner(entry.path, team)
      : null;
  const nameOf = (entry: FolderEntry) => folderLabel(entry.path, team);

  function open(entry: FolderEntry) {
    if (entry.isDirectory) router.push(folderHref(entry.path));
    else router.push({ pathname: "/file", params: { path: entry.path, name: entry.name } });
  }

  function goTo(target: string) {
    const steps = stepsBackTo(navigation.getState()?.routes ?? [], target);
    if (steps) router.dismiss(steps);
    else router.replace(folderHref(target));
  }

  const setWorking = (entry: FolderEntry, working: boolean) =>
    setBusy(({ [entry.path]: _was, ...rest }) =>
      working ? { ...rest, [entry.path]: true } : rest,
    );

  async function busyWith(entry: FolderEntry, work: () => Promise<void>) {
    setWorking(entry, true);
    try {
      await work();
    } finally {
      setWorking(entry, false);
    }
  }

  function act(entry: FolderEntry, action: FileAction) {
    if (action === "open") open(entry);
    else if (action === "share") void busyWith(entry, () => shareEntry(entry.path, entry.name));
    else if (action === "save") void busyWith(entry, () => saveEntry(entry.path, entry.name));
    else if (action === "open-in-app")
      void busyWith(entry, () =>
        openInApp(entry.path, entry.name).catch((error: unknown) => {
          haptics.error();
          Alert.alert("Couldn't open it", errorMessage(error, "Couldn't open the file."));
        }),
      );
    else
      confirmDeleteEntry(entry, nameOf(entry), {
        onStart: () => setWorking(entry, true),
        onDone: () => setWorking(entry, false),
      });
  }

  async function pick(source: "camera" | "photos" | "files") {
    setPicking(false);
    const result = await pickFiles(source, MAX_PICK);
    if (!result) return;
    if ("problem" in result) {
      Alert.alert("Couldn't pick files", result.problem);
      return;
    }
    haptics.tap();
    folderUploads.start(path, result.files);
  }

  const header = (
    <Stack.Screen
      options={{
        title: label,
        headerRight: uploadable
          ? () => (
              <HeaderButton
                label={`Upload to ${label}`}
                onPress={() => {
                  haptics.tap();
                  setPicking(true);
                }}
                testID="files-upload"
              >
                <Upload size={22} color={colors.foreground} />
              </HeaderButton>
            )
          : undefined,
      }}
    />
  );

  const top = (
    <View style={styles.top}>
      <ComputerOfflineNotice style={styles.inset} />
      {path !== ROOT && <Crumbs crumbs={crumbs(path, team)} onPress={goTo} />}
      {uploads.length > 0 && (
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
          testID="uploads"
        >
          {uploads.map((upload, index) => (
            <UploadRow
              key={upload.key}
              upload={upload}
              first={index === 0}
              onRetry={() => folderUploads.retry(upload.key)}
              onDismiss={() => folderUploads.dismiss(upload.key)}
            />
          ))}
        </View>
      )}
    </View>
  );

  const away = folder.error && isComputerAway(folder.error);
  const empty = folder.isLoading ? (
    <View style={styles.state}>
      <Loading />
      {waking && (
        <Text variant="small" muted style={styles.waking} testID="files-waking">
          Waking the computer. This can take a moment.
        </Text>
      )}
    </View>
  ) : away ? (
    <Empty
      icon={<CloudOff size={28} color={colors.mutedForeground} />}
      title="Can't reach the computer"
      body="It's offline or didn't wake in time. Its files show here once it's back."
      action={
        <Button
          title="Try again"
          variant="outline"
          busy={folder.isFetching}
          onPress={() => void folder.refetch()}
          testID="files-retry"
        />
      }
    />
  ) : folder.error ? (
    <LoadError
      title="Couldn't open this folder"
      error={folder.error}
      onRetry={() => void folder.refetch()}
    />
  ) : (
    <Empty
      icon={<FolderOpen size={28} color={colors.mutedForeground} />}
      title="This folder is empty"
      body={
        uploadable
          ? "Upload files from your phone, or ask a teammate to save something here."
          : "Teammates' files show here as they save them."
      }
      action={
        uploadable ? (
          <Button
            title="Upload"
            variant="outline"
            onPress={() => setPicking(true)}
            testID="files-upload-empty"
          />
        ) : undefined
      }
    />
  );

  return (
    <View style={{ flex: 1 }} testID="files-screen">
      {header}
      <FlatList
        data={folder.error ? [] : entries}
        keyExtractor={(entry) => entry.path}
        contentContainerStyle={[styles.content, { paddingBottom: bottom }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            colors={[colors.foreground]}
            progressBackgroundColor={colors.surface}
          />
        }
        ListHeaderComponent={top}
        ListEmptyComponent={empty}
        ListFooterComponent={
          path === ROOT && entries.length > 0 ? (
            <Text variant="small" muted style={styles.footer}>
              Each teammate has a workspace under <FolderName name={TEAMMATES_FOLDER} />.{" "}
              <FolderName name="shared" /> is for everyone, and the browser saves downloads in{" "}
              <FolderName name="shared/downloads" />.
            </Text>
          ) : undefined
        }
        renderItem={({ item, index }) => {
          const teammate = owner(item);
          return (
            <View
              style={[
                styles.cell,
                { backgroundColor: colors.surface, borderColor: colors.border },
                index === 0 && styles.firstCell,
                index === entries.length - 1 && styles.lastCell,
              ]}
            >
              <EntryRow
                entry={item}
                label={nameOf(item)}
                owner={teammate ?? undefined}
                first={index === 0}
                busy={Boolean(busy[item.path])}
                onOpen={() => open(item)}
                onMenu={() => setMenu(item)}
              />
            </View>
          );
        }}
      />
      <PickSheet
        open={picking}
        title={`Upload to ${label}`}
        onClose={() => setPicking(false)}
        onPick={(source) => void pick(source)}
        testID="upload-sheet"
      />
      <FileMenu
        open={menu !== null}
        title={menu ? nameOf(menu) : ""}
        isDirectory={menu?.isDirectory ?? false}
        actions={
          menu?.isDirectory
            ? cantDelete(menu, team)
              ? ["open"]
              : ["open", "delete"]
            : menu && cantDelete(menu, team)
              ? ["open", "open-in-app", "share", "save"]
              : ["open", "open-in-app", "share", "save", "delete"]
        }
        blocked={menu ? cantDelete(menu, team) : null}
        onClose={() => setMenu(null)}
        onAction={(action) => menu && act(menu, action)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: space(4), flexGrow: 1 },
  // The crumbs bring their own side padding; the list's is taken back so they line up.
  top: {
    marginHorizontal: -space(4),
    gap: space(3),
    paddingTop: space(2),
    paddingBottom: space(3),
  },
  inset: { marginHorizontal: space(4) },
  card: {
    marginHorizontal: space(4),
    borderWidth: 1,
    borderRadius: radius.xl,
    overflow: "hidden",
  },
  state: { flex: 1 },
  waking: { textAlign: "center", paddingHorizontal: space(8), marginTop: -space(8) },
  cell: { borderLeftWidth: 1, borderRightWidth: 1, overflow: "hidden" },
  firstCell: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
  },
  lastCell: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.xl,
    borderBottomRightRadius: radius.xl,
  },
  footer: { paddingHorizontal: space(1), paddingTop: space(3) },
  // Folder names, as the web sets them: a name, even one that starts a sentence in lowercase.
  code: { fontFamily: fonts.mono, fontSize: 12.5 },
});
