import { useEffect, useRef, useState, type RefObject } from "react";
import type {
    FlatList,
    LayoutChangeEvent,
    NativeScrollEvent,
    NativeSyntheticEvent,
} from "react-native";
import {
    GestureStateManager,
    useCompetingGestures,
    usePanGesture,
} from "react-native-gesture-handler";
import {
    applyDrag,
    clampedRowAt,
    edgeScrollSpeed,
    rowAt,
    startDrag,
    type DragSession,
} from "../../analysis/drag-select";

/** Width of the selection-check column (row padding + check slot) that starts a drag at once. */
const CHECK_COLUMN = 64;
/** Finger travel that tells a drag along the column from a tap or a sideways swipe. */
const DRAG_SLOP = 8;
/** Hold before a drag starts anywhere in a row (also enters selection mode). */
const LONG_PRESS_MS = 350;
/** Distance from the list edge where auto-scroll starts, and its top speed per frame. */
const EDGE = 72;
const MAX_SPEED = 18;

/**
 * Selecting several rows with one finger (REQ 13–14), like a photo gallery:
 * - hold a row, then drag up or down without lifting the finger;
 * - in selection mode, drag along the check column.
 * The range takes the first row's new state; near the list edges the list scrolls by itself.
 *
 * The list must have rows of exactly `rowHeight` below its header (`getItemLayout`).
 */
export function useDragSelect<T>({
    ids,
    selected,
    setSelected,
    selecting,
    onStart,
    listRef,
    rowHeight,
}: {
    ids: readonly string[];
    selected: ReadonlySet<string>;
    setSelected: (next: Set<string>) => void;
    selecting: boolean;
    /** Called when a drag starts (enters selection mode). */
    onStart: () => void;
    listRef: RefObject<FlatList<T> | null>;
    rowHeight: number;
}) {
    const [dragging, setDragging] = useState(false);
    // Gesture callbacks run on the JS thread and read the latest values through refs.
    const latest = useRef({ ids, selected, setSelected, onStart });
    useEffect(() => {
        latest.current = { ids, selected, setSelected, onStart };
    });
    const layout = useRef({ scrollY: 0, headerHeight: 0, viewportHeight: 0, contentHeight: 0 });
    const session = useRef<{ drag: DragSession; lastRow: number; fingerY: number } | null>(null);
    const frame = useRef<number | null>(null);
    const columnStart = useRef({ x: 0, y: 0 });

    const select = (fingerY: number) => {
        const current = session.current;
        if (!current) return;
        current.fingerY = fingerY;
        const { ids: list, setSelected: set } = latest.current;
        const { scrollY, headerHeight } = layout.current;
        const row = clampedRowAt(scrollY + fingerY, headerHeight, rowHeight, list.length);
        if (row === current.lastRow) return;
        current.lastRow = row;
        set(applyDrag(list, current.drag, row));
    };

    const autoScroll = () => {
        const current = session.current;
        if (!current) {
            frame.current = null;
            return;
        }
        const { scrollY, viewportHeight, contentHeight } = layout.current;
        const speed = edgeScrollSpeed(current.fingerY, viewportHeight, EDGE, MAX_SPEED);
        const next = Math.max(0, Math.min(scrollY + speed, contentHeight - viewportHeight));
        if (speed !== 0 && next !== scrollY) {
            layout.current.scrollY = next;
            listRef.current?.scrollToOffset({ offset: next, animated: false });
            select(current.fingerY);
        }
        frame.current = requestAnimationFrame(autoScroll);
    };

    const begin = (fingerY: number) => {
        const { ids: list, selected: current, setSelected: set, onStart: start } = latest.current;
        const { scrollY, headerHeight } = layout.current;
        const row = rowAt(scrollY + fingerY, headerHeight, rowHeight, list.length);
        if (row === null) return;
        const drag = startDrag(list, current, row);
        session.current = { drag, lastRow: row, fingerY };
        start();
        set(applyDrag(list, drag, row));
        setDragging(true);
        frame.current ??= requestAnimationFrame(autoScroll);
    };

    const end = () => {
        session.current = null;
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = null;
        setDragging(false);
    };

    useEffect(() => end, []);

    // Hold a row, then drag (selection mode starts with the first row).
    const holdDrag = usePanGesture({
        runOnJS: true,
        activateAfterLongPress: LONG_PRESS_MS,
        onActivate: (e) => begin(e.y),
        onUpdate: (e) => select(e.y),
        onFinalize: () => end(),
    });

    // In selection mode a vertical drag that starts on the check column selects at once.
    const columnDrag = usePanGesture({
        runOnJS: true,
        enabled: selecting,
        manualActivation: true,
        onTouchesDown: (e) => {
            const touch = e.allTouches[0];
            if (!touch || touch.x > CHECK_COLUMN) {
                GestureStateManager.fail(e.handlerTag);
                return;
            }
            columnStart.current = { x: touch.x, y: touch.y };
        },
        onTouchesMove: (e) => {
            const touch = e.allTouches[0];
            if (!touch || session.current) return;
            const dx = Math.abs(touch.x - columnStart.current.x);
            const dy = Math.abs(touch.y - columnStart.current.y);
            if (dx > DRAG_SLOP && dx > dy) GestureStateManager.fail(e.handlerTag);
            else if (dy > DRAG_SLOP) GestureStateManager.activate(e.handlerTag);
        },
        onActivate: () => begin(columnStart.current.y),
        onUpdate: (e) => select(e.y),
        onFinalize: () => end(),
    });

    const gesture = useCompetingGestures(columnDrag, holdDrag);

    return {
        gesture,
        /** The list waits for a column drag to fail before it scrolls (only in selection mode). */
        columnDrag: selecting ? columnDrag : undefined,
        dragging,
        onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
            if (!session.current) layout.current.scrollY = e.nativeEvent.contentOffset.y;
        },
        onListLayout: (e: LayoutChangeEvent) => {
            layout.current.viewportHeight = e.nativeEvent.layout.height;
        },
        onContentSizeChange: (_w: number, h: number) => {
            layout.current.contentHeight = h;
        },
        onHeaderLayout: (e: LayoutChangeEvent) => {
            layout.current.headerHeight = e.nativeEvent.layout.height;
        },
    };
}
