// @vitest-environment jsdom
/** Crouching out of a sprint slides on the player's own body, while the sprint stays held. */

import { describe, expect, it } from "vitest";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { defineWorld } from "../../../arcade/engine/shooter/world/define-world.js";
import { PlayerController } from "../../../arcade/engine/shooter/player/controllers.js";
import { PERSON_MOVE } from "../../../arcade/engine/shooter/player/player-rules.js";

describe("crouch at a sprint", () => {
    it("slides for a while, faster than a crouched walk", () => {
        const world = defineWorld({
            bounds: { minX: -500, maxX: 500, minZ: -500, maxZ: 500 }, groundHeight: () => 0,
            spawns: { person: { x: 0, z: 0 } }, vehicles: {}
        });
        const controller = new PlayerController(new THREE.Scene(), [], world);
        controller.viewYaw = 0;
        controller.keys = { forward: true, turbo: true };
        for (let i = 0; i < 60; i++) controller.updatePerson(1 / 60);
        controller.toggleCrouch();
        const person = controller.entities.person;
        for (let i = 0; i < 20; i++) {
            controller.updatePerson(1 / 60);
            expect(person.sliding).toBe(true);
        }
        expect(person.speed).toBeGreaterThan(PERSON_MOVE.crouch * 2);
    });
});
