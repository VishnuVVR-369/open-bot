import { Directory, File, Paths } from "expo-file-system";

/**
 * Files attached to messages waiting in the outbox, kept in the app's own storage until they're
 * uploaded: a picked file lives in the cache, which Android may clear, and a photo's URI may not
 * outlive the app. Each message has its own folder, named by its client id.
 */
const root = () => new Directory(Paths.document, "outbox");

/** A file name that can't leave its folder, kept readable. */
const safeName = (name: string) => name.replace(/[/\\]/g, "_").slice(-120) || "file";

/** Copy a picked file into the message's folder; resolves with the copy's URI. */
export async function keepOutboxFile(
  clientId: string,
  index: number,
  picked: { uri: string; name: string },
): Promise<string> {
  const folder = new Directory(root(), clientId);
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  const target = new File(folder, `${index}-${safeName(picked.name)}`);
  if (target.exists) target.delete();
  await new File(picked.uri).copy(target);
  return target.uri;
}

/** Forget a message's files: it was sent, or deleted. */
export function removeOutboxFiles(clientId: string): void {
  try {
    const folder = new Directory(root(), clientId);
    if (folder.exists) folder.delete();
  } catch (error) {
    console.warn("couldn't remove an outbox message's files", error);
  }
}

/**
 * Forget the folders of messages no longer waiting: a copy made just before the app was killed,
 * before its message was saved, would stay otherwise.
 */
export function pruneOutboxFiles(waiting: ReadonlySet<string>): void {
  try {
    const folder = root();
    if (!folder.exists) return;
    for (const entry of folder.list()) if (!waiting.has(entry.name)) entry.delete();
  } catch (error) {
    console.warn("couldn't tidy the outbox's files", error);
  }
}

/** Forget every kept file (signing out). */
export function removeAllOutboxFiles(): void {
  try {
    const folder = root();
    if (folder.exists) folder.delete();
  } catch (error) {
    console.warn("couldn't remove the outbox's files", error);
  }
}
