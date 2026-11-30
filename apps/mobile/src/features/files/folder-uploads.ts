import { cantAttach, type UploadAnswer } from "@open-bot/api";
import { isRetryable, isStateConflict } from "../../lib/errors";
import { fileActionError } from "./folders";
import type { PickedFile } from "./uploads";

/**
 * Where a file going to a folder is: waiting its turn, sending its bytes, being put in the folder,
 * there (`path`), or stopped with a reason you can retry.
 */
export type FolderUploadPhase = "queued" | "uploading" | "adding" | "done" | "failed";

export interface FolderUpload {
  key: string;
  /** The folder on the computer it goes to. */
  dir: string;
  file: PickedFile;
  /**
   * One id for every attempt, so neither step ever makes a second copy. Replaced only when the
   * server says that upload can't be added anymore.
   */
  uploadId: string;
  phase: FolderUploadPhase;
  /** How much of the file has been sent, 0 to 1. */
  progress: number;
  /** The bytes are on the computer: a retry only puts it in the folder. */
  uploaded: boolean;
  /** Where it went, once it's there; a taken name gets a number. */
  path?: string;
  error?: string;
}

export interface FolderUploadDeps {
  /** Sends the bytes (`uploadAttachment`), retrying under the same id. */
  upload: (
    file: PickedFile,
    options: { uploadId: string; onProgress: (fraction: number) => void; signal: AbortSignal },
  ) => Promise<UploadAnswer>;
  /** Puts the finished upload in the folder (`files.add`); the same id answers the same path. */
  add: (uploadId: string, dir: string) => Promise<{ path: string }>;
  newId: () => string;
  /** A file arrived in `dir`, so its listing is stale. */
  onAdded: (dir: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** How often putting it in the folder is tried when the answer is lost, and the waits between. */
export const ADD_DELAYS_MS = [1_000, 3_000];

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Files you're uploading from the phone into folders on the computer. They go one at a time, as
 * on the web, and keep going when you leave the folder: coming back shows where each one is.
 * Each is sent as an upload (retried under its one id until it's whole), then added to its folder
 * by that id, which is safe to repeat after a lost answer.
 */
export function createFolderUploads(deps: FolderUploadDeps) {
  const sleep = deps.sleep ?? wait;
  let items: FolderUpload[] = [];
  const listeners = new Set<() => void>();
  const controllers = new Map<string, AbortController>();
  let running = false;

  function publish(next: FolderUpload[]) {
    items = next;
    for (const listener of listeners) listener();
  }
  const find = (key: string) => items.find((item) => item.key === key);
  function patch(key: string, change: Partial<FolderUpload>) {
    if (!find(key)) return;
    publish(items.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }

  async function addToFolder(item: FolderUpload, signal: AbortSignal): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { path } = await deps.add(item.uploadId, item.dir);
        patch(item.key, { phase: "done", path, progress: 1, error: undefined });
        deps.onAdded(item.dir);
        return;
      } catch (error) {
        const delay = ADD_DELAYS_MS[attempt];
        if (signal.aborted) return;
        if (isStateConflict(error)) {
          // The upload can't be added anymore (cleaned up, or it never finished): Retry sends the
          // file again under a new id, rather than asking for the same one forever.
          patch(item.key, {
            phase: "failed",
            error: fileActionError(error),
            uploaded: false,
            uploadId: deps.newId(),
            progress: 0,
          });
          return;
        }
        if (delay === undefined || !isRetryable(error)) {
          patch(item.key, { phase: "failed", error: fileActionError(error) });
          return;
        }
        await sleep(delay);
        if (signal.aborted) return;
      }
    }
  }

  async function send(item: FolderUpload): Promise<void> {
    const controller = new AbortController();
    controllers.set(item.key, controller);
    try {
      if (!item.uploaded) {
        patch(item.key, { phase: "uploading", progress: 0, error: undefined });
        const answer = await deps.upload(item.file, {
          uploadId: item.uploadId,
          signal: controller.signal,
          onProgress: (progress) => patch(item.key, { progress }),
        });
        if (controller.signal.aborted) return;
        if (answer.kind !== "complete") {
          patch(item.key, {
            phase: "failed",
            error:
              answer.kind === "signedOut"
                ? "Sign in again to upload files."
                : answer.kind === "retry"
                  ? "The upload didn't go through. Check your connection."
                  : answer.message,
          });
          return;
        }
        patch(item.key, { uploaded: true, progress: 1 });
      }
      patch(item.key, { phase: "adding", error: undefined });
      await addToFolder({ ...item, uploaded: true }, controller.signal);
    } finally {
      controllers.delete(item.key);
    }
  }

  /** Sends the queue, one file at a time, until nothing is waiting. */
  async function drain() {
    if (running) return;
    running = true;
    try {
      for (let next = items.find((item) => item.phase === "queued"); next;) {
        await send(next);
        next = items.find((item) => item.phase === "queued");
      }
    } finally {
      running = false;
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => items,

    /** Queues files for `dir`. One too big for an upload fails at once, saying so. */
    start(dir: string, files: PickedFile[]) {
      const added: FolderUpload[] = files.map((file) => {
        const problem = cantAttach(file);
        return {
          key: deps.newId(),
          dir,
          file,
          uploadId: deps.newId(),
          phase: problem ? "failed" : "queued",
          progress: 0,
          uploaded: false,
          error: problem ?? undefined,
        };
      });
      publish([...items, ...added]);
      void drain();
    },

    /** Tries a failed one again: from where it stopped, under the same id. */
    retry(key: string) {
      const item = find(key);
      if (item?.phase !== "failed" || cantAttach(item.file)) return;
      patch(key, { phase: "queued", error: undefined });
      void drain();
    },

    /**
     * Stops one that's waiting or sending, or clears one that failed or arrived. One already
     * being put in the folder finishes there; it can't be taken back halfway.
     */
    dismiss(key: string) {
      if (find(key)?.phase === "adding") return;
      controllers.get(key)?.abort();
      publish(items.filter((item) => item.key !== key));
    },

    /** Forgets the ones that arrived and are now in their folder's listing (`paths`). */
    settle(dir: string, paths: ReadonlySet<string>) {
      const kept = items.filter(
        (item) => !(item.dir === dir && item.phase === "done" && item.path && paths.has(item.path)),
      );
      if (kept.length !== items.length) publish(kept);
    },

    /** Stops and forgets every one, as signing out does. */
    clear() {
      for (const controller of controllers.values()) controller.abort();
      publish([]);
    },
  };
}

export type FolderUploads = ReturnType<typeof createFolderUploads>;
