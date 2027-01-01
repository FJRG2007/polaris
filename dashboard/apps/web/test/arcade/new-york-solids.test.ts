/**
 * Rocks, benches and posts are solid to the collision query.
 */

import { describe, expect, it } from "vitest";

import * as solids from "../../../arcade/engine/shooter/world/solids.js";
import { ColliderGrid } from "../../../arcade/engine/shooter/world/collider-grid.js";

describe("a solid prop", () => {
    const rock = solids.roundSolid({ x: 10, z: 10, rx: 4, rz: 3, minY: 0, maxY: 3 });
    const bench = solids.boxSolid({ x: 0, z: 0, w: 1.9, d: 0.55, maxY: 1.1, rot: Math.PI / 2 });

    it("blocks whoever would stand in it", () => {
        const grid = new ColliderGrid([rock, bench]);
        expect(grid.blocked(10, 10)).toBe(true);
        expect(grid.blocked(0, 0.7)).toBe(true);
        expect(grid.blocked(20, 10)).toBe(false);
    });

    it("keeps its turn", () => {
        expect(solids.withinBox(bench, 0, 0.9)).toBe(true);
        expect(solids.withinBox(bench, 0.9, 0)).toBe(false);
    });
});
