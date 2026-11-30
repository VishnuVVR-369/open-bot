import { safe } from "@orpc/client";
import { Alert, ToastAndroid } from "react-native";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { queryClient, queryKeys } from "@/lib/query";
import { saveToPhone, shareFile } from "./files";
import { deleteQuestion, fileActionError, parentFolder, type FolderEntry } from "./folders";

/**
 * Asks, in the web's words, then deletes a file or folder from the computer. A refusal (one the
 * computer needs, a teammate's workspace) says why, in the server's words. `onDone` runs once
 * it's answered either way, deleted or not, so a busy row can settle.
 */
export function confirmDeleteEntry(
  entry: Pick<FolderEntry, "path" | "name" | "isDirectory">,
  label: string,
  { onStart, onDone }: { onStart?: () => void; onDone?: (deleted: boolean) => void } = {},
) {
  haptics.warning();
  const question = deleteQuestion(entry, label);
  Alert.alert(question.title, question.body, [
    { text: "Cancel", style: "cancel" },
    {
      text: "Delete",
      style: "destructive",
      onPress: async () => {
        onStart?.();
        const result = await safe(api.files.remove({ path: entry.path }));
        const folder = parentFolder(entry.path);
        if (folder) await queryClient.invalidateQueries({ queryKey: queryKeys.folder(folder) });
        if (result.error) {
          haptics.error();
          Alert.alert(`Couldn't delete ${entry.name}`, fileActionError(result.error));
          onDone?.(false);
          return;
        }
        haptics.success();
        queryClient.removeQueries({ queryKey: queryKeys.file(entry.path) });
        onDone?.(true);
      },
    },
  ]);
}

/** Downloads a file and offers it to another app through Android's share sheet. */
export async function shareEntry(path: string, name: string): Promise<void> {
  try {
    await shareFile(path, name);
  } catch (error) {
    haptics.error();
    Alert.alert("Couldn't share it", errorMessage(error, "Couldn't share it. Try again."));
  }
}

/** Downloads a file into the phone's Downloads, and says the name it got there. */
export async function saveEntry(path: string, name: string): Promise<void> {
  try {
    const saved = await saveToPhone(path, name);
    haptics.success();
    ToastAndroid.show(`Saved to Downloads as ${saved}`, ToastAndroid.SHORT);
  } catch (error) {
    haptics.error();
    Alert.alert("Couldn't save it", errorMessage(error, "Couldn't save it. Try again."));
  }
}
