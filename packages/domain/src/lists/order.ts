/**
 * Lists you put in your own order: teammates (inside an area, or in none), group chats and areas.
 * The server saves an order as a list of ids; these say what that list is after a move, so the
 * web app and the phone move rows the same way and show the move before the server answers.
 */

/**
 * The order a list ends up in when you ask for `given`: those ids first, once each, then the
 * rest of `current` in its order (one added on another device meanwhile). The caller drops ids
 * that can't be in the list.
 */
export function listOrder(current: readonly string[], given: readonly string[]): string[] {
  const first = [...new Set(given)];
  const taken = new Set(first);
  return [...first, ...current.filter((id) => !taken.has(id))];
}

/** The list with `id` moved one place up (-1) or down (1); unchanged at either end. */
export function moveBy(ids: readonly string[], id: string, by: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return [...ids];
  const order = [...ids];
  [order[from], order[to]] = [order[to]!, order[from]!];
  return order;
}

/**
 * The list with `id` dropped just before `before`, or at the end when `before` is null or not in
 * the list. `id` may come from another list.
 */
export function dropBefore(ids: readonly string[], id: string, before: string | null): string[] {
  const rest = ids.filter((entry) => entry !== id);
  const at = before === null ? -1 : rest.indexOf(before);
  return at < 0 ? [...rest, id] : [...rest.slice(0, at), id, ...rest.slice(at)];
}

/**
 * `items` with the ones `belongs` picks put in `ids` order, each taking the place one of them had,
 * and everything else where it was. A list the app shows filtered (one area's teammates) then
 * reads in the new order straight away. Picked items left out of `ids` follow, in their order.
 */
export function inOrder<T extends { id: string }>(
  items: readonly T[],
  ids: readonly string[],
  belongs: (item: T) => boolean,
): T[] {
  const picked = items.filter(belongs);
  const byId = new Map(picked.map((item) => [item.id, item]));
  const order = listOrder(
    picked.map((item) => item.id),
    ids.filter((id) => byId.has(id)),
  );
  let next = 0;
  return items.map((item) => (belongs(item) ? byId.get(order[next++]!)! : item));
}

/** Your group chats in your order, from all your chats. */
export function groupChatsInOrder<T extends { kind: string; position: number | null }>(
  chats: readonly T[],
): T[] {
  return chats
    .filter((chat) => chat.kind === "group")
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}
