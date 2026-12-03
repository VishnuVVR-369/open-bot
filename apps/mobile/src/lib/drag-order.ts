import { dropBefore } from "@open-bot/domain";

/**
 * Where a row held and dragged would land, from where the rows are on screen. Pure, so the
 * screen code only measures and draws.
 */

/** A row on screen: its list, and its top and height in window points. */
export interface RowFrame {
  id: string;
  list: string;
  y: number;
  height: number;
}

/** A place between rows: in `list`, just before `before` (last when null), drawn at `y`. */
export interface Gap {
  list: string;
  before: string | null;
  y: number;
}

/**
 * Where the dragged row lands, from its leading edge (`edge`): its top while it's dragged up, its
 * bottom while it's dragged down. It lands above the first other row whose middle that edge hasn't
 * passed, so a row takes its neighbour's place once it covers half of it. Between two lists, past
 * the last row of one and before the first of the next, it's under that last row or above that
 * first one, whichever is nearer. The dragged row isn't a place to drop on, so a list it alone is
 * in has none.
 */
export function nearestGap(rows: readonly RowFrame[], dragged: string, edge: number): Gap | null {
  const others = rows.filter((row) => row.id !== dragged);
  const last = others.at(-1);
  if (!last) return null;
  const end = (row: RowFrame): Gap => ({ list: row.list, before: null, y: row.y + row.height });
  const index = others.findIndex((row) => row.y + row.height / 2 > edge);
  if (index === -1) return end(last);
  const next = others[index]!;
  const above: Gap = { list: next.list, before: next.id, y: next.y };
  const previous = others[index - 1];
  if (!previous || previous.list === next.list) return above;
  const under = end(previous);
  return Math.abs(under.y - edge) <= Math.abs(above.y - edge) ? under : above;
}

/**
 * The list the drop makes, or null when it leaves everything as it was: dropped back where it came
 * from in its own list.
 */
export function droppedOrder(
  lists: ReadonlyMap<string, readonly string[]>,
  from: string,
  dragged: string,
  gap: Gap,
): string[] | null {
  const ids = lists.get(gap.list) ?? [];
  const order = dropBefore(ids, dragged, gap.before);
  const same = from === gap.list && order.every((id, index) => id === ids[index]);
  return same ? null : order;
}
