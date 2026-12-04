"use client";

import { type Area, type AreaInput, arrangeInArea } from "@open-bot/domain";
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { attempt } from "@/lib/client/mutate";
import { api, orpc } from "@/lib/client/rpc";
import type { AppState } from "@/lib/types";
import { parseFolded, toggleFolded } from "./folded";

/**
 * Changing your areas and who is in them. Each says what went wrong in a toast and answers null,
 * so a view only acts on success. App state, which the sidebar and Home read, is refreshed at
 * once; the `teammates` event refreshes the other tabs and the phone.
 */
export function useAreaActions() {
  const queryClient = useQueryClient();
  /** With `quiet`, the caller says what went wrong, from `onError`. */
  async function run<T>(
    call: Promise<T>,
    failure: string,
    onError?: (error: string) => void,
  ): Promise<T | null> {
    const result = await attempt(call);
    if (!result.ok) {
      if (onError) onError(result.error);
      else toast.error(failure, { description: result.error });
      return null;
    }
    await queryClient.invalidateQueries({ queryKey: orpc.app.state.key() });
    return result.data;
  }
  return {
    /**
     * Puts teammates in an area (none with null) in this order, as one list: the rows move at
     * once, and the refresh after the answer puts back what the server kept if it said no.
     */
    arrange: async (areaId: string | null, teammateIds: string[]) => {
      const key = orpc.app.state.queryKey();
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<AppState>(key, (state) =>
        state
          ? { ...state, teammates: arrangeInArea(state.teammates, areaId, teammateIds) }
          : state,
      );
      const done = await run(
        api.teammates.arrange({ areaId, teammateIds }),
        "Couldn't move the teammate",
      );
      if (!done) await queryClient.invalidateQueries({ queryKey: key });
      return done;
    },
    create: (input: AreaInput) => run(api.areas.create(input), "Couldn't add the area"),
    update: (areaId: string, input: AreaInput) =>
      run(api.areas.update({ areaId, ...input }), "Couldn't save the area"),
    reorder: (areaIds: string[]) => run(api.areas.reorder({ areaIds }), "Couldn't move the area"),
    remove: (areaId: string) => run(api.areas.remove({ areaId }), "Couldn't delete the area"),
    /**
     * Moves the row at once, and back if the server says no: only that teammate's area, so news
     * that came in meanwhile (a status, a move on another device) stays. `onError` says why
     * instead of the toast.
     */
    setArea: async (
      teammateId: string,
      areaId: string | null,
      onError?: (error: string) => void,
    ) => {
      const key = orpc.app.state.queryKey();
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient
        .getQueryData<AppState>(key)
        ?.teammates.find((teammate) => teammate.id === teammateId)?.areaId;
      const put = (value: string | null) =>
        queryClient.setQueryData<AppState>(key, (state) =>
          state
            ? {
                ...state,
                teammates: state.teammates.map((teammate) =>
                  teammate.id === teammateId ? { ...teammate, areaId: value } : teammate,
                ),
              }
            : state,
        );
      put(areaId);
      const done = await run(
        api.teammates.setArea({ teammateId, areaId }),
        "Couldn't move the teammate",
        onError,
      );
      if (!done) {
        if (before !== undefined) put(before);
        // The refresh this move cancelled may have carried why it failed (the area was deleted on
        // another device), and another device may have moved this teammate meanwhile.
        await queryClient.invalidateQueries({ queryKey: key });
      }
      return done;
    },
  };
}

const FOLDED_KEY = "open-bot:folded-areas";
const foldedListeners = new Set<() => void>();
/** What was last folded here: storage may refuse it (a private window), and folding still works. */
let lastFolded: string | null = null;

function readFolded(): string {
  if (lastFolded !== null) return lastFolded;
  try {
    return localStorage.getItem(FOLDED_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function subscribeFolded(listener: () => void) {
  foldedListeners.add(listener);
  // Folding in another tab folds here too.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== FOLDED_KEY) return;
    lastFolded = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    foldedListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * The areas you folded in the sidebar, kept in this browser only. Every area shows open until the
 * page is in the browser, so the server's render and the first one agree.
 */
export function useFoldedAreas(
  areas: readonly Area[],
): [folded: ReadonlySet<string>, toggle: (areaId: string) => void] {
  const raw = useSyncExternalStore(subscribeFolded, readFolded, () => "[]");
  const folded = new Set(parseFolded(raw));
  const toggle = (areaId: string) => {
    lastFolded = toggleFolded(
      readFolded(),
      areaId,
      areas.map((area) => area.id),
    );
    try {
      localStorage.setItem(FOLDED_KEY, lastFolded);
    } catch {
      // Refused: folding then lasts until the page reloads.
    }
    for (const listener of foldedListeners) listener();
  };
  return [folded, toggle];
}
