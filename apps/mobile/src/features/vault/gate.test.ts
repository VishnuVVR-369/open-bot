import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { queryKeys } from "../../lib/query";
import {
  asksOnReturn,
  createVaultScreens,
  forgetVault,
  shouldAskHere,
  VAULT_SETTLE_MS,
  vaultEditorHeader,
  vaultReadEnabled,
  vaultScreenData,
} from "./gate";

function setup() {
  let now = 0;
  const timers: { run: () => void; at: number; cleared: boolean }[] = [];
  const calls: string[] = [];
  const screens = createVaultScreens({
    setTimer: (run, ms) => {
      const timer = { run, at: now + ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true),
    hide: () => calls.push("hide"),
    left: () => calls.push("left"),
  });
  return {
    screens,
    calls,
    advance(ms: number) {
      now += ms;
      for (const timer of timers)
        if (!timer.cleared && timer.at <= now) {
          timer.cleared = true;
          timer.run();
        }
    },
  };
}

describe("being in the vault", () => {
  it("hides from screenshots from the first vault screen, and leaves a second after the last", () => {
    const t = setup();
    const list = t.screens.enter();
    expect(t.calls).toEqual(["hide"]);
    list();
    t.advance(VAULT_SETTLE_MS - 1);
    expect(t.calls).toEqual(["hide"]);
    expect(t.screens.hidden()).toBe(true);
    t.advance(1);
    expect(t.calls).toEqual(["hide", "left"]);
    expect(t.screens.hidden()).toBe(false);
  });

  it("isn't left by moving between vault screens", () => {
    const t = setup();
    const list = t.screens.enter();
    // The list opens an editor: the list blurs a moment before the editor is focused.
    list();
    t.advance(200);
    const editor = t.screens.enter();
    t.advance(VAULT_SETTLE_MS * 3);
    expect(t.calls).toEqual(["hide"]);
    // The editor saves and goes back: the list is focused again before the editor goes.
    const back = t.screens.enter();
    editor();
    editor();
    t.advance(VAULT_SETTLE_MS * 3);
    expect(t.screens.count()).toBe(1);
    expect(t.calls).toEqual(["hide"]);
    back();
    t.advance(VAULT_SETTLE_MS);
    expect(t.calls).toEqual(["hide", "left"]);
  });

  it("is left when a purchase opens its chat, though the budget stays mounted under it", () => {
    const t = setup();
    // The budget screen blurs as the chat comes to the front; the chat isn't a vault screen.
    const budget = t.screens.enter();
    budget();
    t.advance(VAULT_SETTLE_MS);
    expect(t.calls).toEqual(["hide", "left"]);
    // Back from the chat: in the vault again, which hides and asks again.
    t.screens.enter();
    expect(t.calls).toEqual(["hide", "left", "hide"]);
  });

  it("drops what the vault read, and nothing else, once you leave", () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.vault, []);
    client.setQueryData(queryKeys.spending("t1"), { budgetCents: 5000 });
    client.setQueryData(queryKeys.spending("t2"), { budgetCents: null });
    client.setQueryData(["teammates", "list"], []);
    forgetVault(client);
    expect(client.getQueryData(queryKeys.vault)).toBeUndefined();
    expect(client.getQueryData(queryKeys.spending("t1"))).toBeUndefined();
    expect(client.getQueryData(queryKeys.spending("t2"))).toBeUndefined();
    expect(client.getQueryData(["teammates", "list"])).toEqual([]);
  });
});

/**
 * A vault screen's query as its hook builds it on each render (`useVaultItems`): `open` is the
 * lock as that render saw it. React renders again only a moment after the vault locks.
 */
function vaultScreen(client: QueryClient, lock: { open: boolean }) {
  const reads: ((value: string[]) => void)[] = [];
  const options = (open: boolean) => ({
    queryKey: queryKeys.vault,
    queryFn: () => new Promise<string[]>((resolve) => reads.push(resolve)),
    enabled: vaultReadEnabled(open, () => lock.open),
  });
  const observer = new QueryObserver(client, options(lock.open));
  const results: (string[] | undefined)[] = [];
  const unmount = observer.subscribe((result) => results.push(result.data));
  return {
    reads,
    results,
    unmount,
    result: () => observer.getCurrentResult(),
    /** React renders the screen again, with the lock as it is now. */
    render: () => observer.setOptions(options(lock.open)),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("leaving the vault with a screen still in the stack", () => {
  // The budget screen stays mounted under a purchase's chat. Removing its query left the screen
  // its last answer, and its observer built the query again and read it with the vault locked.
  it("leaves nothing read, and reads nothing, while a mounted screen waits under another", async () => {
    const client = new QueryClient();
    const lock = { open: true };
    const screen = vaultScreen(client, lock);
    expect(screen.reads).toHaveLength(1);
    screen.reads[0]!(["GitHub"]);
    await settle();
    expect(screen.result().data).toEqual(["GitHub"]);

    // Left: the vault locks and forgets, before React has rendered the screen again.
    lock.open = false;
    forgetVault(client);
    await settle();
    expect(client.getQueryData(queryKeys.vault)).toBeUndefined();
    expect(screen.result().data).toBeUndefined();
    expect(screen.results.at(-1)).toBeUndefined();

    // The screen renders again, and an app event asks for the vault meanwhile: no read.
    screen.render();
    await client.invalidateQueries({ queryKey: queryKeys.vault });
    await settle();
    expect(screen.reads).toHaveLength(1);
    expect(client.getQueryData(queryKeys.vault)).toBeUndefined();

    // Opened again: it reads as the screen renders.
    lock.open = true;
    screen.render();
    expect(screen.reads).toHaveLength(2);
    screen.unmount();
  });

  // Its query emptied, the budget screen showed "Couldn't load the budget" in place of its editor,
  // which took what you typed with it; reading again once opened showed a spinner in its place.
  it("keeps the screen's editor through the lock and the read once it opens", async () => {
    const client = new QueryClient();
    const lock = { open: true };
    const screen = vaultScreen(client, lock);
    screen.reads[0]!(["GitHub"]);
    await settle();
    const shown = screen.result().data!;
    expect(vaultScreenData(screen.result(), null)).toBe(shown);

    lock.open = false;
    forgetVault(client);
    screen.render();
    await settle();
    expect(vaultScreenData(screen.result(), shown)).toBe(shown);
    lock.open = true;
    screen.render();
    expect(screen.result().isLoading).toBe(true);
    expect(vaultScreenData(screen.result(), shown)).toBe(shown);
    screen.reads[1]!(["GitHub", "Visa"]);
    await settle();
    expect(vaultScreenData(screen.result(), shown)).toEqual(["GitHub", "Visa"]);

    // Before its first read it's loading, also while locked; a failed first read is an error.
    expect(vaultScreenData({ data: undefined, isPending: true }, null)).toBe("loading");
    expect(vaultScreenData({ data: undefined, isPending: false }, null)).toBeNull();
    screen.unmount();
  });

  it("calls off a read on its way as it leaves", async () => {
    const client = new QueryClient();
    const lock = { open: true };
    const screen = vaultScreen(client, lock);
    lock.open = false;
    forgetVault(client);
    // The answer comes after the vault was left: it's not kept.
    screen.reads[0]!(["GitHub"]);
    await settle();
    expect(client.getQueryData(queryKeys.vault)).toBeUndefined();
    expect(screen.result().data).toBeUndefined();
    screen.unmount();
  });

  it("never reads while the vault is locked, even before the first answer", async () => {
    const client = new QueryClient();
    const screen = vaultScreen(client, { open: false });
    await settle();
    expect(screen.reads).toHaveLength(0);
    expect(screen.result().isPending).toBe(true);
    expect(screen.result().isFetching).toBe(false);
    screen.unmount();
  });
});

describe("when the vault asks for your fingerprint", () => {
  it("asks on a screen in front, with the app on screen, only while it's locked", () => {
    expect(shouldAskHere({ open: false, focused: true, active: true })).toBe(true);
    expect(shouldAskHere({ open: true, focused: true, active: true })).toBe(false);
    // Behind another screen, or with the app going away (the prompt itself makes it inactive).
    expect(shouldAskHere({ open: false, focused: false, active: true })).toBe(false);
    expect(shouldAskHere({ open: false, focused: true, active: false })).toBe(false);
  });

  it("leaves coming back to the app's lock when that asks first", () => {
    const appRelocks = (at: number | null, now: number) => at !== null && now - at >= 300_000;
    const back = { appRelocks, backgroundedAt: 0, now: 300_000 };
    expect(asksOnReturn({ ...back, appLock: true })).toBe(false);
    expect(asksOnReturn({ ...back, appLock: false })).toBe(true);
    expect(asksOnReturn({ ...back, appLock: true, now: 60_000 })).toBe(true);
  });

  it("names the item in the header only while it's open", () => {
    expect(vaultEditorHeader("login", "GitHub", true)).toBe("Edit GitHub");
    expect(vaultEditorHeader("login", "GitHub", false)).toBe("Edit login");
    expect(vaultEditorHeader("card", "Personal Visa", false)).toBe("Edit card");
    expect(vaultEditorHeader("card", null, false)).toBe("Add a card");
  });
});
