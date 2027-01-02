/** Running somebody over takes the vehicle's own box going through them, on both ends of a session. */

import { describe, expect, it, vi } from "vitest";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";
import { HITBOX, ramHit } from "../../../arcade/engine/shooter/vehicles/ramming.js";

// A bike heading +z that came from z = 0 to z = 0.5
const bike = { x: 0, z: 0.5, px: 0, pz: 0, heading: 0, speed: 9 };

describe("a bike going by somebody", () => {
    it("misses them a metre and a half to the side and hits them in its way", () => {
        expect(ramHit(bike, { x: 1.5, z: 0.8 }, HITBOX.cyclist)).toBeNull();
        expect(ramHit(bike, { x: 0.3, z: 0.8 }, HITBOX.cyclist)).not.toBeNull();
    });

    it("hits what it went through between two frames, not what is running ahead as fast", () => {
        const far = { ...bike, z: 3 };
        expect(ramHit(far, { x: 0, z: 1.5 }, HITBOX.cyclist)).not.toBeNull();
        expect(ramHit(bike, { x: 0, z: 1, vx: 0, vz: 8 }, HITBOX.cyclist)).toBeNull();
    });
});

describe("a run-over reported by another player", () => {
    it("is taken only by somebody who was there", () => {
        const hurtPlayer = vi.fn();
        const shooter = { time: 10, player: { x: 1.5, z: 0.8 }, hurtPlayer };
        const world = new SharedWorld({
            shooter, controller: { world: { vehicles: {} }, activeMode: "person" }, lead: () => false,
            self: () => ({ id: "a" }), send: () => {}
        });
        world.active = true;
        world.peers = new Map([["b", { id: "b", x: 0, z: 0.5, mode: "cyclist" }]]);
        const event = { t: "ram", to: "a", ...bike };
        world.onEvent("b", false, event);
        expect(hurtPlayer).not.toHaveBeenCalled();
        shooter.player = { x: 0.2, z: 0.8 };
        world.onEvent("b", false, event);
        expect(hurtPlayer).toHaveBeenCalledOnce();
    });
});
