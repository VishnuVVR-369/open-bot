import { moveBy } from "@open-bot/domain";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AccessibilityActionEvent,
  Animated,
  type GestureResponderEvent,
  type HostInstance,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { droppedOrder, type Gap, nearestGap, type RowFrame } from "@/lib/drag-order";
import { haptics } from "@/lib/haptics";
import { radius, useColors } from "@/theme";

/**
 * Lists you put in your own order by hand. Hold a row to lift it, drag it, and let go where the
 * line shows: in its list or, with more than one list, another one. Let go without dragging and
 * the row does what holding it always did (`onHold`). With TalkBack, a row's actions move it a
 * place up or down.
 */

/** What a row spreads on its pressable. */
export interface DragHandlers {
  onLongPress: (event: GestureResponderEvent) => void;
  onPressOut: () => void;
  accessibilityActions: { name: string; label: string }[];
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
}

interface Lifted {
  id: string;
  list: string;
  /** Where the finger was when the row lifted, in window points. */
  startY: number;
  row: { x: number; y: number; width: number; height: number };
  container: { x: number; y: number };
  frames: RowFrame[];
  content: ReactNode;
  onHold: () => void;
}

interface Registry {
  register: (id: string, list: string, view: HostInstance | null) => void;
  lift: (lifted: Omit<Lifted, "row" | "container" | "frames">) => void;
  /** The finger came up from a held row before anything took over its touch. */
  pressOut: (id: string) => void;
  move: (list: string, id: string, by: -1 | 1) => void;
  lifted: string | null;
}

const DragContext = createContext<Registry | null>(null);

/** Dragging further than this is a drag; less, and letting go is a hold. */
const SLOP = 8;
/** How far in from the row's sides the line and its ring end, and the ring's size. */
const LINE_INSET = 12;
const RING = 8;

type Box = { x: number; y: number; width: number; height: number };
function measure(view: HostInstance): Promise<Box> {
  return new Promise((resolve) =>
    view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height })),
  );
}

export function DragOrder({
  lists,
  onDrop,
  onLift,
  edgeToEdge = false,
  style,
  children,
}: {
  /** Each list's ids in order, by the list's key; the order they show in on screen. */
  lists: ReadonlyMap<string, readonly string[]>;
  /** A row moved: `list` is now `ids`, in that order. */
  onDrop: (list: string, ids: string[]) => void;
  /** A row lifted (true) or was put down (false): the scroll view around stops scrolling. */
  onLift?: (lifted: boolean) => void;
  /** The rows run from edge to edge of the screen, so the lifted row keeps square sides. */
  edgeToEdge?: boolean;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const colors = useColors();
  const container = useRef<HostInstance>(null);
  const views = useRef(new Map<string, { list: string; view: HostInstance }>());
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const [gap, setGap] = useState<Gap | null>(null);
  const liftedRef = useRef<Lifted | null>(null);
  const gapRef = useRef<Gap | null>(null);
  const far = useRef(0);
  /** The container has taken the touch from the row, so the row's press ending is no hold. */
  const taken = useRef(false);
  const dy = useRef(new Animated.Value(0)).current;
  const listsRef = useRef(lists);
  listsRef.current = lists;

  const aim = (next: Gap | null) => {
    const shown =
      next && liftedRef.current
        ? droppedOrder(listsRef.current, liftedRef.current.list, liftedRef.current.id, next)
          ? next
          : null
        : null;
    if (shown?.list === gapRef.current?.list && shown?.before === gapRef.current?.before) return;
    // A tick each time the line moves to a new place, as a list's notches would.
    if (shown) haptics.tap();
    gapRef.current = shown;
    setGap(shown);
  };

  const finish = (drop: boolean) => {
    const current = liftedRef.current;
    if (!current) return;
    const target = gapRef.current;
    liftedRef.current = null;
    gapRef.current = null;
    setLifted(null);
    setGap(null);
    dy.setValue(0);
    onLift?.(false);
    if (!drop) return;
    if (far.current < SLOP) {
      current.onHold();
      return;
    }
    const order = target && droppedOrder(listsRef.current, current.list, current.id, target);
    if (order) {
      haptics.success();
      onDrop(target.list, order);
    }
  };

  const registry = useMemo<Registry>(
    () => ({
      register: (id, list, view) => {
        if (view) views.current.set(id, { list, view });
        else views.current.delete(id);
      },
      lift: (start) => {
        const box = container.current;
        if (!box) return;
        far.current = 0;
        taken.current = false;
        onLift?.(true);
        const entries = [...views.current.entries()];
        void Promise.all([measure(box), ...entries.map(([, { view }]) => measure(view))]).then(
          ([outer, ...boxes]) => {
            const frames = entries
              .map(([id, { list }], index) => ({
                id,
                list,
                y: boxes[index]!.y,
                height: boxes[index]!.height,
              }))
              // On screen top to bottom, which is the lists' order too.
              .sort((a, b) => a.y - b.y);
            const row = boxes[entries.findIndex(([id]) => id === start.id)];
            if (!row) {
              onLift?.(false);
              return;
            }
            const next = { ...start, row, container: { x: outer!.x, y: outer!.y }, frames };
            liftedRef.current = next;
            setLifted(next);
          },
        );
      },
      pressOut: (id) => {
        // Let go before dragging: nothing took the touch, so this is the hold. When the container
        // takes the touch, the row's press ends too, and that is the drag starting.
        if (liftedRef.current?.id === id && !taken.current) finish(true);
      },
      move: (list, id, by) => {
        const ids = listsRef.current.get(list) ?? [];
        const order = moveBy(ids, id, by);
        if (order.some((entry, index) => entry !== ids[index])) onDrop(list, order);
      },
      lifted: lifted?.id ?? null,
    }),
    // `finish` and `onLift` read refs, so the registry only changes with what's lifted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lifted?.id, onDrop],
  );

  return (
    <DragContext.Provider value={registry}>
      <View
        ref={container}
        style={style}
        // Once a row is up, the next move is the drag's: it takes the touch from the row.
        onMoveShouldSetResponderCapture={() => liftedRef.current !== null}
        onResponderGrant={() => {
          taken.current = true;
          // True keeps the scroll view around from taking the touch natively mid-drag.
          return true;
        }}
        onResponderTerminationRequest={() => false}
        onResponderMove={(event) => {
          const current = liftedRef.current;
          if (!current) return;
          const moved = event.nativeEvent.pageY - current.startY;
          far.current = Math.max(far.current, Math.abs(moved));
          dy.setValue(moved);
          const top = current.row.y + moved;
          aim(nearestGap(current.frames, current.id, moved < 0 ? top : top + current.row.height));
        }}
        onResponderRelease={() => finish(true)}
        onResponderTerminate={() => finish(false)}
      >
        {children}
        {lifted && gap && (
          <View
            pointerEvents="none"
            style={[
              styles.line,
              {
                top: gap.y - lifted.container.y - 1,
                // The ring hangs off the line's start, so the two ends sit as far from the row's.
                left: lifted.row.x - lifted.container.x + LINE_INSET + RING,
                width: lifted.row.width - 2 * LINE_INSET - RING,
                backgroundColor: colors.foreground,
              },
            ]}
            testID="drop-line"
          >
            <View
              style={[
                styles.ring,
                { borderColor: colors.foreground, backgroundColor: colors.background },
              ]}
            />
          </View>
        )}
        {lifted && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.ghost,
              edgeToEdge && styles.square,
              {
                top: lifted.row.y - lifted.container.y,
                left: lifted.row.x - lifted.container.x,
                width: lifted.row.width,
                height: lifted.row.height,
                backgroundColor: colors.surface,
                borderColor: colors.border,
                transform: [{ translateY: dy }, { scale: edgeToEdge ? 1 : 1.02 }],
              },
            ]}
          >
            {lifted.content}
          </Animated.View>
        )}
      </View>
    </DragContext.Provider>
  );
}

/**
 * One row of a `DragOrder` list. `children` draws the row from the handlers it spreads on its
 * pressable; it's drawn again, without them, as the row you drag.
 */
export function DragRow({
  id,
  list,
  label,
  onHold,
  children,
}: {
  id: string;
  list: string;
  /** What TalkBack calls it when it moves. */
  label: string;
  /** Held and let go without dragging. */
  onHold: () => void;
  children: (handlers: DragHandlers | null) => ReactNode;
}) {
  const registry = useContext(DragContext);
  const ref = useCallback(
    (view: HostInstance | null) => {
      registry?.register(id, list, view);
    },
    // The registry's own functions don't change; only what's lifted does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, list, registry?.register],
  );
  if (!registry) return <>{children(null)}</>;
  const handlers: DragHandlers = {
    onLongPress: (event) => {
      haptics.press();
      registry.lift({ id, list, startY: event.nativeEvent.pageY, content: children(null), onHold });
    },
    onPressOut: () => registry.pressOut(id),
    accessibilityActions: [
      { name: "moveUp", label: `Move ${label} up` },
      { name: "moveDown", label: `Move ${label} down` },
    ],
    onAccessibilityAction: (event) => {
      if (event.nativeEvent.actionName === "moveUp") registry.move(list, id, -1);
      if (event.nativeEvent.actionName === "moveDown") registry.move(list, id, 1);
    },
  };
  return (
    <View ref={ref} collapsable={false} style={registry.lifted === id ? styles.away : undefined}>
      {children(handlers)}
    </View>
  );
}

const styles = StyleSheet.create({
  away: { opacity: 0.3 },
  ghost: {
    position: "absolute",
    overflow: "hidden",
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth * 2,
    elevation: 10,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  square: { borderRadius: 0, borderLeftWidth: 0, borderRightWidth: 0 },
  line: { position: "absolute", height: 2, borderRadius: 1, zIndex: 5, elevation: 11 },
  ring: {
    position: "absolute",
    left: -RING,
    top: -(RING - 2) / 2,
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 2,
  },
});
