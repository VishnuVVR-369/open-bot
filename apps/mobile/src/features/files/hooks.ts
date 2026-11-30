import { useQuery } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { useMemo, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { isRetryable } from "@/lib/errors";
import { queryClient, queryKeys } from "@/lib/query";
import { onSignOut } from "@/lib/session";
import { createFolderUploads } from "./folder-uploads";
import { isComputerAway } from "./folders";
import { uploadAttachment } from "./uploads";

/**
 * A folder on the computer. Asking wakes a sleeping computer, which can take a while; one that
 * couldn't be reached isn't asked again on its own, since that would only wait as long again.
 */
export const useFolder = (path: string) =>
  useQuery({
    queryKey: queryKeys.folder(path),
    queryFn: () => api.files.list({ path }),
    retry: (failures, error) => !isComputerAway(error) && isRetryable(error) && failures < 2,
  });

/** Files going from the phone into folders on the computer, for as long as the app runs. */
export const folderUploads = createFolderUploads({
  upload: uploadAttachment,
  add: (uploadId, dir) => api.files.add({ uploadId, dir }),
  newId: () => Crypto.randomUUID(),
  onAdded: (dir) => void queryClient.invalidateQueries({ queryKey: queryKeys.folder(dir) }),
});
onSignOut(() => folderUploads.clear());

/** The files going into `dir`, oldest first. */
export function useFolderUploads(dir: string) {
  const all = useSyncExternalStore(folderUploads.subscribe, folderUploads.snapshot);
  return useMemo(() => all.filter((item) => item.dir === dir), [all, dir]);
}
