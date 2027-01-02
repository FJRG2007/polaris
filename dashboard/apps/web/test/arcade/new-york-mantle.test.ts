/**
 * Climbing ledges: which edge a jump reaches and the way up it.
 */

import { describe, expect, it } from "vitest";

import * as mantle from "../../../arcade/engine/shooter/player/mantle.js";

interface Box { minZ: number; maxZ: number; minY?: number; maxY: number }

const ahead = { x: 0, z: 1 };
const feet = { x: 0, y: 0, z: 0 };
const over = (c: Box, _x: number, z: number, radius: number) => z + radius > c.minZ && z - radius < c.maxZ;
const find = (...boxes: Box[]) => mantle.findLedge(feet, ahead, () => boxes, over);

describe("a ledge ahead", () => {
    it("is climbed up to about two metres, and no higher", () => {
        expect(find({ minZ: 0.7, maxZ: 3, maxY: 1.8 })?.y).toBe(1.8);
        expect(find({ minZ: 0.7, maxZ: 3, maxY: 2.6 })).toBeNull();
        expect(find({ minZ: 0.7, maxZ: 3, maxY: 0.2 })).toBeNull();
    });

    it("is left alone where something stands on top of it", () => {
        expect(find({ minZ: 0.7, maxZ: 3, maxY: 1.2 }, { minZ: 0.7, maxZ: 3, minY: 1.2, maxY: 4 })).toBeNull();
    });

    it("goes up first and then over", () => {
        const to = { x: 0, y: 2, z: 1 };
        expect(mantle.mantleAt(feet, to, 0.4).z).toBe(0);
        expect(mantle.mantleAt(feet, to, 1)).toEqual(to);
    });
});
