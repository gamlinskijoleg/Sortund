/**
 * Drag-to-select in the analysis list (like a photo gallery): the finger goes down on one row (the
 * anchor) and every row between the anchor and the row under the finger takes the anchor's new
 * state. Rows the range leaves again get back the state they had when the drag started.
 */
export type DragSession = {
    anchor: number;
    /** true: the drag selects rows; false: it clears them (it started on a selected row). */
    adding: boolean;
    /** Selection when the drag started. */
    base: ReadonlySet<string>;
};

/** Row under a point of the list, or null over the header or below the last row. */
export function rowAt(
    contentY: number,
    headerHeight: number,
    rowHeight: number,
    count: number
): number | null {
    if (rowHeight <= 0 || contentY < headerHeight) return null;
    const row = Math.floor((contentY - headerHeight) / rowHeight);
    return row < count ? row : null;
}

/** Like `rowAt`, but a finger above or below the rows counts as the first or last row. */
export function clampedRowAt(
    contentY: number,
    headerHeight: number,
    rowHeight: number,
    count: number
): number {
    if (count === 0 || rowHeight <= 0) return 0;
    const row = Math.floor((contentY - headerHeight) / rowHeight);
    return Math.min(count - 1, Math.max(0, row));
}

export function startDrag(
    ids: readonly string[],
    selected: ReadonlySet<string>,
    anchor: number
): DragSession {
    const id = ids[anchor];
    return { anchor, adding: id === undefined || !selected.has(id), base: new Set(selected) };
}

/** Selection while the finger is over row `current`. */
export function applyDrag(ids: readonly string[], drag: DragSession, current: number): Set<string> {
    const next = new Set(drag.base);
    const from = Math.max(0, Math.min(drag.anchor, current));
    const to = Math.min(ids.length - 1, Math.max(drag.anchor, current));
    for (let i = from; i <= to; i++) {
        const id = ids[i];
        if (id === undefined) continue;
        if (drag.adding) next.add(id);
        else next.delete(id);
    }
    return next;
}

/**
 * Auto-scroll speed (points per frame) while the finger is near an edge of the list: negative
 * near the top, positive near the bottom, faster the closer it gets; 0 elsewhere.
 */
export function edgeScrollSpeed(
    y: number,
    viewportHeight: number,
    edge: number,
    maxSpeed: number
): number {
    if (viewportHeight <= 0 || edge <= 0) return 0;
    if (y < edge) return -maxSpeed * Math.min(1, (edge - y) / edge);
    if (y > viewportHeight - edge)
        return maxSpeed * Math.min(1, (y - (viewportHeight - edge)) / edge);
    return 0;
}
