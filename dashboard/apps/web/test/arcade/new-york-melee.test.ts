/**
 * Fist fighting: who a punch reaches and how somebody knocked down gets up.
 */

import { describe, expect, it } from "vitest";

import * as melee from "../../../arcade/engine/shooter/combat/melee.js";

const ahead = { x: 0, z: 1 };
const here = { x: 0, z: 0 };

describe("a punch", () => {
    it("reaches the nearest one in front and nobody behind or too far", () => {
        const near = { x: 0.2, z: 1 };
        const far = { x: 0, z: 1.6 };
        expect(melee.meleeTarget(here, ahead, [far, near])).toBe(near);
        expect(melee.meleeTarget(here, ahead, [{ x: 0, z: -1 }, { x: 0, z: 3 }])).toBeNull();
    });

    it("puts somebody down, and they get up again", () => {
        expect(melee.knockPose(0)).toBe(0);
        expect(melee.knockPose(2)).toBeCloseTo(0.9);
        expect(melee.knockPose(3.8)).toBeCloseTo(0.5);
        expect(melee.knockPose(5)).toBeNull();
    });
});
