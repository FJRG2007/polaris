/**
 * A car driven into something solid stops and loses health.
 */

import { describe, expect, it } from "vitest";

import * as damage from "../../../arcade/engine/shooter/vehicles/damage.js";
import * as solids from "../../../arcade/engine/shooter/world/solids.js";
import * as controllers from "../../../arcade/engine/shooter/player/controllers.js";

describe("a car against a tree", () => {
    it("stops and is damaged", () => {
        const tree = solids.roundSolid({ x: 0, z: 2.3, rx: 0.3, rz: 0.3, minY: 0, maxY: 5 });
        const world = { activeMode: "car", fleet: null, nearColliders: () => [tree],
            world: { bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, groundMinZ: 0 } };
        const car = { type: "car", heading: 0, speed: 20, vx: 0, vz: 0, position: { x: 0, y: 0, z: 0 } };
        controllers.PlayerController.prototype.resolveHorizontalCollision.call(world, car.position, 1.35, car);
        expect(car.speed).toBeLessThanOrEqual(0);
        expect(damage.conditionOf(car)).toBeLessThan(damage.VEHICLE_HEALTH);
    });

    it("burns and then blows up", () => {
        const car = { condition: 20 };
        expect(damage.stageOf(car)).toBe("fire");
        expect(damage.burn(car, 1)).toBe(false);
        expect(damage.burn(car, 10)).toBe(true);
    });

    it("takes no harm from a nudge", () => {
        expect(damage.impactDamage(4)).toBe(0);
    });
});
