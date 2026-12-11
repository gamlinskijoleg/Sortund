/**
 * Drag-to-select in the analysis list: row lookup, range selection and edge auto-scroll.
 */
import {
    applyDrag,
    clampedRowAt,
    edgeScrollSpeed,
    rowAt,
    startDrag,
} from "../../src/analysis/drag-select";

const ids = ["a", "b", "c", "d", "e"];

describe("rowAt", () => {
    it("maps a content offset to a row below the header", () => {
        expect(rowAt(100, 100, 64, 5)).toBe(0);
        expect(rowAt(100 + 64 * 2 + 10, 100, 64, 5)).toBe(2);
    });

    it("returns null over the header and below the last row", () => {
        expect(rowAt(99, 100, 64, 5)).toBeNull();
        expect(rowAt(100 + 64 * 5, 100, 64, 5)).toBeNull();
    });

    it("returns null for a broken row height", () => {
        expect(rowAt(200, 100, 0, 5)).toBeNull();
    });
});

describe("clampedRowAt", () => {
    it("clamps to the first and last row", () => {
        expect(clampedRowAt(0, 100, 64, 5)).toBe(0);
        expect(clampedRowAt(10_000, 100, 64, 5)).toBe(4);
        expect(clampedRowAt(100 + 64 * 3, 100, 64, 5)).toBe(3);
    });

    it("returns 0 for an empty list", () => {
        expect(clampedRowAt(500, 100, 64, 0)).toBe(0);
    });
});

describe("drag selection", () => {
    it("selects the range when the drag starts on an unselected row", () => {
        const drag = startDrag(ids, new Set(), 1);
        expect(drag.adding).toBe(true);
        expect([...applyDrag(ids, drag, 3)].sort()).toEqual(["b", "c", "d"]);
    });

    it("works upwards as well", () => {
        const drag = startDrag(ids, new Set(), 3);
        expect([...applyDrag(ids, drag, 1)].sort()).toEqual(["b", "c", "d"]);
    });

    it("clears the range when the drag starts on a selected row", () => {
        const drag = startDrag(ids, new Set(["a", "b", "c", "d"]), 3);
        expect(drag.adding).toBe(false);
        expect([...applyDrag(ids, drag, 2)].sort()).toEqual(["a", "b"]);
    });

    it("restores rows the range leaves again", () => {
        const drag = startDrag(ids, new Set(["e"]), 0);
        expect([...applyDrag(ids, drag, 4)].sort()).toEqual(["a", "b", "c", "d", "e"]);
        // Back to row 1: c and d return to unselected, e keeps its original selection.
        expect([...applyDrag(ids, drag, 1)].sort()).toEqual(["a", "b", "e"]);
    });

    it("keeps selected tracks outside the list (another filter tab)", () => {
        const drag = startDrag(ids, new Set(["x"]), 0);
        expect(applyDrag(ids, drag, 1).has("x")).toBe(true);
    });

    it("ignores rows outside the list", () => {
        const drag = startDrag(ids, new Set(), 3);
        expect([...applyDrag(ids, drag, 99)].sort()).toEqual(["d", "e"]);
    });
});

describe("edgeScrollSpeed", () => {
    it("is 0 away from the edges", () => {
        expect(edgeScrollSpeed(300, 600, 60, 20)).toBe(0);
    });

    it("scrolls up near the top and down near the bottom, faster closer to the edge", () => {
        expect(edgeScrollSpeed(30, 600, 60, 20)).toBe(-10);
        expect(edgeScrollSpeed(0, 600, 60, 20)).toBe(-20);
        expect(edgeScrollSpeed(570, 600, 60, 20)).toBe(10);
        expect(edgeScrollSpeed(700, 600, 60, 20)).toBe(20);
    });

    it("is 0 for an unmeasured list", () => {
        expect(edgeScrollSpeed(10, 0, 60, 20)).toBe(0);
    });
});
