/** A vehicle running into somebody: who it catches, and which way they go. */

import { describe, expect, it } from "vitest";
import { ramHit } from "../../../arcade/engine/shooter/vehicles/ramming.js";

const car = { x: 0, z: 0, heading: 0, speed: 12 };
const size = { halfWidth: 0.86, halfLength: 2.18 };

describe("ramming", () => {
    it("throws somebody ahead along the way it goes and out to their side", () => {
        const hit = ramHit(car, { x: 0.5, z: 2 }, size)!;
        expect(hit.vz).toBeCloseTo(10.8);
        expect(hit.vx).toBeGreaterThan(0);
        expect(ramHit(car, { x: -0.5, z: 2 }, size)!.vx).toBeLessThan(0);
    });

    it("misses whoever is beside it, behind it, or met too slowly", () => {
        expect(ramHit(car, { x: 2, z: 1 }, size)).toBeNull();
        expect(ramHit(car, { x: 0, z: -2 }, size)).toBeNull();
        expect(ramHit({ ...car, speed: 2 }, { x: 0, z: 2 }, size)).toBeNull();
        expect(ramHit({ ...car, speed: -12 }, { x: 0, z: -2 }, size)).not.toBeNull();
    });
});
