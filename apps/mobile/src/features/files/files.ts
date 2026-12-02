import { fileKind } from "@open-bot/domain";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import Downloads from "../../../modules/downloads";
import { requestHeaders } from "../../lib/auth";
import { APP_URL } from "../../lib/config";
import { FileError } from "../../lib/errors";
import { checked, refuseWhileMismatched } from "../../lib/version-check";
import { downloadProblem } from "./folders";

/** A file on the computer, as the web serves it to you. */
export function fileUrl(path: string, inline = true): string {
  return `${APP_URL}/api/files/download?${inline ? "inline=1&" : ""}path=${encodeURIComponent(path)}`;
}

export const fileName = (path: string) => path.split("/").pop() || "file";

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function mimeOf(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (MIME[extension]) return MIME[extension];
  const kind = fileKind(name);
  if (kind === "markdown" || kind === "text") return "text/plain";
  if (kind === "csv") return "text/csv";
  return "application/octet-stream";
}

const fetchFile = checked((url: string, headers: Record<string, string>) =>
  fetch(url, { headers }),
);

/** Fetches a text file from the computer. */
export async function readTextFile(path: string): Promise<string> {
  const response = await fetchFile(fileUrl(path), await requestHeaders());
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new FileError(response.status, body?.error ?? "Couldn't open the file.");
  }
  return response.text();
}

/**
 * Downloads a file from the computer to the phone's cache. Each file gets its own folder, so the
 * name stays the same, and fetching it again replaces the last copy. A failure is a `FileError`
 * that says why in words (`downloadProblem`), as each of these helpers throws.
 */
export async function downloadToCache(path: string, name = fileName(path)): Promise<File> {
  const folder = new Directory(Paths.cache, "files", encodeURIComponent(path).slice(-120));
  try {
    // A native transfer, not a fetch: it passes the same check before it starts.
    refuseWhileMismatched();
    if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
    return await File.downloadFileAsync(fileUrl(path, false), new File(folder, name), {
      headers: await requestHeaders(),
      idempotent: true,
    });
  } catch (error) {
    throw new FileError(0, downloadProblem(error));
  }
}

/** Opens a file in an app on the phone that can show it (a PDF viewer, a spreadsheet app). */
export async function openInApp(path: string, name = fileName(path)): Promise<void> {
  const file = await downloadToCache(path, name);
  const mimeType = mimeOf(name);
  if (!(await file.canPreview({ mimeType })))
    throw new FileError(0, "No app on this phone can open this kind of file.");
  await file.preview({ title: name, mimeType });
}

/** Offers a file to another app through Android's share sheet: a chat, email, Drive. */
export async function shareFile(path: string, name = fileName(path)): Promise<void> {
  const file = await downloadToCache(path, name);
  if (!(await Sharing.isAvailableAsync())) throw new FileError(0, "This phone can't share files.");
  await Sharing.shareAsync(file.uri, { mimeType: mimeOf(name), dialogTitle: name });
}

/**
 * Keeps a copy of a file in the phone's Downloads, and answers the name it got there (Android
 * numbers one that's taken).
 */
export async function saveToPhone(path: string, name = fileName(path)): Promise<string> {
  const file = await downloadToCache(path, name);
  try {
    return await Downloads.save(file.uri, name);
  } catch {
    throw new FileError(0, "Couldn't save it in Downloads. Check the phone has space.");
  }
}
