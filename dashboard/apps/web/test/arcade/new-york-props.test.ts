/**
 * Loose street things: a vehicle knocks them away and they come to rest.
 */

import { describe, expect, it } from "vitest";

import * as props from "../../../arcade/engine/shooter/world/prop-physics.js";

const car = { x: 0, z: 0, heading: 0, speed: 12, halfWidth: 0.86, halfLength: 2.18 };
const flat = () => 0;
const open = () => false;

describe("a loose prop", () => {
    it("is knocked over and forwards by a car, then stops", () => {
        const bin = props.createProp("bin", 0, 2);
        expect(props.pushProp(bin, car)).toBe(true);
        for (let i = 0; i < 600; i++) props.stepProp(bin, 1 / 60, flat, open);
        expect(bin.z).toBeGreaterThan(4);
        expect(bin.tilt).toBeCloseTo(Math.PI / 2, 1);
        expect(bin.moving).toBe(false);
    });

    it("is left alone by a car that misses it", () => {
        expect(props.pushProp(props.createProp("cone", 3, 0), car)).toBe(false);
    });
});
