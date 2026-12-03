import {
  MOBILE_API_HEADER,
  mobileApiMismatchWords,
  uploadHeaders,
  uploadUrl,
  uploadWithRetries,
  type UploadAnswer,
} from "@open-bot/api";
import * as Crypto from "expo-crypto";
import { File, UploadType } from "expo-file-system";
import { api } from "../../lib/api";
import { requestHeaders } from "../../lib/auth";
import { APP_URL } from "../../lib/config";
import {
  headerValue,
  isVersionMismatch,
  noteAnswer,
  refuseWhileMismatched,
  versionMismatch,
} from "../../lib/version-check";

/** A file picked on the phone, read from disk when it's sent. */
export interface PickedFile {
  uri: string;
  name: string;
  mime: string;
  size: number;
}

/**
 * Upload a picked file, straight from disk, with progress: an attachment for a message, or a file
 * that `files.add` then puts in a folder. It keeps one id for every attempt (`uploadId`, or a new
 * one), so a retry after a lost answer never stores the file twice; before sending it again, it
 * asks whether the last attempt made it after all. The outbox passes the id it keeps with the
 * file, so that holds across app restarts too.
 */
export async function uploadAttachment(
  picked: PickedFile,
  options: { onProgress: (fraction: number) => void; signal: AbortSignal; uploadId?: string },
): Promise<UploadAnswer> {
  if (options.signal.aborted) return { kind: "failed", message: "Cancelled." };
  const uploadId = options.uploadId ?? Crypto.randomUUID();
  let file: File;
  let headers: Record<string, string>;
  try {
    file = new File(picked.uri);
    const size = file.size ?? picked.size;
    const sha256 = await file.digest("SHA-256");
    headers = uploadHeaders({ ...picked, size }, sha256);
  } catch {
    return { kind: "failed", message: "Couldn't read this file. Pick it again." };
  }
  const url = uploadUrl(APP_URL, uploadId);
  // The server refusing this build ends the upload at once: sending it again can't help, so its
  // retries stop as a cancelled upload's do.
  const upload = new AbortController();
  const cancel = () => upload.abort();
  options.signal.addEventListener("abort", cancel, { once: true });
  try {
    const answer = await uploadWithRetries({
      signal: upload.signal,
      status: () => api.uploads.status({ uploadId }),
      send: async () => {
        try {
          // A native transfer, not a fetch: it passes the same check, before it starts and on
          // its answer, so no bytes go to a server that refuses this build.
          refuseWhileMismatched();
          const yours = await requestHeaders();
          if (upload.signal.aborted) throw new Error("Cancelled.");
          const task = file.createUploadTask(url, {
            signal: upload.signal,
            httpMethod: "PUT",
            uploadType: UploadType.BINARY_CONTENT,
            headers: { ...headers, ...yours },
            onProgress: ({ bytesSent, totalBytes }) =>
              options.onProgress(totalBytes > 0 ? Math.min(1, bytesSent / totalBytes) : 0),
          });
          const sent = (await task.uploadAsync()) ?? null;
          if (sent) noteAnswer(sent.status, headerValue(sent.headers, MOBILE_API_HEADER));
          return sent;
        } catch (error) {
          if (isVersionMismatch(error)) upload.abort();
          throw error;
        }
      },
    });
    const mismatch = versionMismatch();
    return mismatch && answer.kind !== "complete"
      ? { kind: "failed", message: mobileApiMismatchWords(mismatch).short }
      : answer;
  } finally {
    options.signal.removeEventListener("abort", cancel);
  }
}
