/**
 * BUG-0119: tables (with their chairs) drawn on top of each other and labels
 * spilling out of their table. The layout invariant: after fit and at any
 * zoom, no two footprints (table + chairs + selection ring) intersect, no
 * table falls under 48 px, and every label row fits inside its table.
 */

import { describe, expect, it } from "vitest";
import { TABLE_MIN_PX, type TableBox } from "@polaris-app/hospitality/src/model/floor";
import { collisions, dragTo, editorBox, fitLabel, footprint, freeSpot, intersects, overlaps, planLayout, pointerUnits, spreadTables, tableTop, textWidth } from "@polaris-app/hospitality/src/model/floor-layout";

/** The harness fixture's grid that showed the bug: 2x2 tables three units apart. */
function grid(count: number, opts: { pitch?: number; seats?: (i: number) => number; shape?: (i: number) => string } = {}): TableBox[] {
    const cols = Math.ceil(Math.sqrt(count * 1.5));
    const pitch = opts.pitch ?? 3;
    return Array.from({ length: count }, (_, i) => ({
        x: (i % cols) * pitch,
        y: Math.floor(i / cols) * pitch,
        width: 2,
        height: 2,
        shape: opts.shape ? opts.shape(i) : i % 4 === 0 ? "round" : "square",
        seats: opts.seats ? opts.seats(i) : i % 3 === 0 ? 2 : 4
    }));
}

const SCREENS = { pda: { width: 340, height: 420 }, tablet: { width: 1248, height: 535 }, desktop: { width: 1334, height: 500 }, tv: { width: 1888, height: 800 } };

describe("floor layout (BUG-0119)", () => {
    it("the fixture that showed the bug overlaps as saved, and does not once laid out", () => {
        const saved = grid(12);
        expect(collisions(saved).length).toBeGreaterThan(0);
        const { tables } = planLayout(saved, SCREENS.tablet);
        expect(collisions(tables)).toEqual([]);
    });

    for (const count of [4, 12, 30, 60]) {
        for (const [screen, space] of Object.entries(SCREENS)) {
            for (const shape of ["round", "square"]) {
                it(`${count} ${shape} tables, 2-8 seats, on ${screen}: apart after fit and at every zoom`, () => {
                    const saved = grid(count, { shape: () => shape, seats: (i) => 2 + (i % 7) });
                    for (const zoom of [1, 1.25, 1.5625, 2, 4]) {
                        const { tables, box, scale } = planLayout(saved, space, zoom);
                        expect(collisions(tables)).toEqual([]);
                        expect(scale).not.toBeNull();
                        // Every footprint is inside the drawn box, and a table is never under a thumb.
                        for (const t of tables) {
                            const f = footprint(t);
                            expect(f.x).toBeGreaterThanOrEqual(box.x - 1e-9);
                            expect(f.y).toBeGreaterThanOrEqual(box.y - 1e-9);
                            expect(f.x + f.width).toBeLessThanOrEqual(box.x + box.width + 1e-9);
                            expect(f.y + f.height).toBeLessThanOrEqual(box.y + box.height + 1e-9);
                            expect(Math.min(t.width, t.height) * scale!).toBeGreaterThanOrEqual(TABLE_MIN_PX - 1e-9);
                        }
                    }
                });
            }
        }
    }

    it("tables saved on top of each other go on a grid in reading order, sizes kept", () => {
        const stacked: TableBox[] = Array.from({ length: 9 }, (_, i) => ({ x: 1 + i * 0.1, y: 1, width: i % 2 ? 4 : 2, height: 2, shape: "square", seats: 6 }));
        const placed = spreadTables(stacked, 1.5);
        expect(collisions(placed)).toEqual([]);
        expect(placed.map((t) => t.width)).toEqual(stacked.map((t) => t.width));
        expect(placed[0]!.y).toBeLessThanOrEqual(placed[8]!.y);
    });

    it("a plan already apart keeps its positions relative to each other", () => {
        const roomy = grid(6, { pitch: 5 });
        const placed = spreadTables(roomy);
        expect(placed.map((t) => [t.x, t.y])).toEqual(roomy.map((t) => [t.x, t.y]));
    });

    it("is deterministic", () => {
        const saved = grid(30);
        expect(planLayout(saved, SCREENS.tablet)).toEqual(planLayout(saved, SCREENS.tablet));
    });

    it("label rows always fit inside the table, round or square, dropping the least important first", () => {
        const rows = [
            { key: "name", text: "Terraza 12", size: 0.6, bold: true, icon: 0.9 },
            { key: "total", text: "1.234,56 EUR", size: 0.42, minSize: 0.3 },
            { key: "minutes", text: "125 min - Ana María de los Ángeles", short: "125 min", size: 0.36, minSize: 0.3 }
        ];
        for (const shape of ["round", "square"]) {
            for (const [width, height] of [[1, 1], [2, 2], [3, 2], [4, 2], [6, 3]] as const) {
                const table = { x: 3, y: 4, width, height, shape, seats: 4 };
                const fitted = fitLabel(table, rows);
                for (const row of fitted) {
                    const cx = table.x + table.width / 2;
                    expect(row.left).toBeGreaterThanOrEqual(table.x - 1e-9);
                    expect(row.left + row.width).toBeLessThanOrEqual(table.x + table.width + 1e-9);
                    expect(Math.abs(row.left + row.width / 2 - cx)).toBeLessThan(1e-9);
                    expect(row.width).toBeCloseTo((row.iconSize > 0 ? row.iconSize + row.size * 0.15 : 0) + textWidth(row.text, row.size, row.bold));
                    expect(row.y).toBeLessThanOrEqual(table.y + table.height);
                }
                // An amount is shrunk, never cut: whole, or left to the title.
                expect(fitted.find((r) => r.key === "total")?.text ?? "1.234,56 EUR").toBe("1.234,56 EUR");
                // The order is kept: a row is only there when every row above it is.
                expect(fitted.map((r) => r.key)).toEqual(rows.slice(0, fitted.length).map((r) => r.key));
            }
        }
        // A round 2x2 table cannot fit the waiter beside the minutes: it gets the short text or none.
        const round = fitLabel({ x: 0, y: 0, width: 2, height: 2, shape: "round", seats: 4 }, rows);
        expect(round.find((r) => r.key === "minutes")?.text ?? "125 min").toBe("125 min");
    });

    it("the editor slides a table dropped on another table to the nearest clear spot", () => {
        const others: TableBox[] = [{ x: 4, y: 4, width: 2, height: 2, shape: "square", seats: 4 }];
        const dropped: TableBox = { x: 4.5, y: 4, width: 2, height: 2, shape: "round", seats: 6 };
        const spot = freeSpot(dropped, others);
        expect(intersects(tableTop({ ...dropped, ...spot }), tableTop(others[0]!))).toBe(false);
        expect(Math.hypot(spot.x - dropped.x, spot.y - dropped.y)).toBeLessThan(5);
        // Already free: stays where it was put.
        expect(freeSpot({ ...dropped, x: 12, y: 12 }, others)).toEqual({ x: 12, y: 12 });
    });
});

/**
 * BUG-0240 / BUG-0233: the editor refused the owner's own arrangement. A table
 * let go with its chairs near another's slid away by itself, the starter room
 * counted as "overlapping" (so its name could not be saved), and the drawing
 * rescaled under the finger while a table was dragged.
 */
describe("floor editor placement (BUG-0240, BUG-0233)", () => {
    /** The room every new venue starts with (lib/catalog.ts seedFloor). */
    const starter: TableBox[] = Array.from({ length: 8 }, (_, i) => ({ x: (i % 4) * 3 + 1, y: Math.floor(i / 4) * 3 + 1, width: 2, height: 2, shape: i % 3 === 2 ? "round" : "square", seats: i % 4 === 3 ? 6 : 4 }));

    it("the starter room has no table standing on another, so it can be saved", () => {
        expect(overlaps(starter)).toEqual([]);
    });

    it("a table let go with its chairs near another's stays exactly where it was put", () => {
        const others = starter.slice(1);
        // One unit of floor under the second row: chairs meet, tops do not.
        const dropped = { ...starter[0]!, x: 4, y: 6.5 };
        expect(freeSpot(dropped, others)).toEqual({ x: 4, y: 6.5 });
        // Pushed together, touching: two tables made one, still allowed.
        expect(freeSpot({ ...starter[0]!, x: 3, y: 1 }, others.filter((t) => t.x !== 4 || t.y !== 1))).toEqual({ x: 3, y: 1 });
    });

    it("tables standing on each other are reported, touching ones are not", () => {
        const a: TableBox = { x: 0, y: 0, width: 2, height: 2, shape: "square", seats: 4 };
        expect(overlaps([a, { ...a, x: 1 }])).toEqual([[0, 1]]);
        expect(overlaps([a, { ...a, x: 2 }])).toEqual([]);
    });

    it("the editor floor only grows, and keeps room past the furthest table", () => {
        const box = editorBox(starter);
        expect(box).toEqual({ width: 24, height: 16 });
        const far = editorBox([{ ...starter[0]!, x: 30, y: 20 }], box);
        expect(far.width).toBeGreaterThanOrEqual(32 + 2);
        expect(far.height).toBeGreaterThanOrEqual(22 + 2);
        // Moving the table back never shrinks the drawing under the finger.
        expect(editorBox(starter, far)).toEqual(far);
    });

    it("maps a pointer to grid units with the drawing's one scale, and keeps a dragged table on the floor", () => {
        const box = { width: 24, height: 16 };
        // 480 x 400 px: the width decides (20 px a unit), the floor sits at the top-left.
        expect(pointerUnits({ x: 110, y: 70 }, { left: 10, top: 10, width: 480, height: 400 }, box)).toEqual({ x: 5, y: 3 });
        expect(pointerUnits({ x: 0, y: 0 }, { left: 0, top: 0, width: 0, height: 0 }, box)).toBeNull();
        const table = starter[0]!;
        expect(dragTo(table, { x: 5.2, y: 3.8 }, box)).toEqual({ x: 5, y: 4 });
        expect(dragTo(table, { x: -3, y: 40 }, box)).toEqual({ x: 0, y: 14 });
    });

    it("the live plan keeps the editor's arrangement: a plan apart as saved draws as saved on any screen", () => {
        const roomy = grid(6, { pitch: 5 });
        for (const space of Object.values(SCREENS)) {
            const { tables } = planLayout(roomy, space);
            expect(tables.map((t) => [t.x, t.y])).toEqual(roomy.map((t) => [t.x, t.y]));
        }
    });

    it("a plan whose chairs meet is spaced out by one factor, so the arrangement keeps its shape", () => {
        const { tables } = planLayout(starter, SCREENS.tv);
        expect(collisions(tables)).toEqual([]);
        const center = (t: TableBox) => [t.x + t.width / 2, t.y + t.height / 2] as const;
        const k = center(tables[1]!)[0] / center(starter[1]!)[0];
        tables.forEach((t, i) => {
            expect(center(t)[0]).toBeCloseTo(center(starter[i]!)[0] * k);
            expect(center(t)[1]).toBeCloseTo(center(starter[i]!)[1] * k);
        });
    });
});
