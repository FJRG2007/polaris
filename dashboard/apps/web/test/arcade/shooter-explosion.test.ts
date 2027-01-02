// An exploding car: it happens once however often it is told, shakes by distance, and its shell stays while seen.
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { describe, expect, it } from "vitest";
import { Explosions, MOST_WRECKS, shakeAt, spentWrecks } from "../../../arcade/engine/shooter/vehicles/explosion.js";

describe("an explosion", () => {
    it("shakes the view less the further off it is", () => {
        expect(shakeAt(0)).toBe(1);
        expect(shakeAt(20)).toBeGreaterThan(shakeAt(35));
        expect(shakeAt(80)).toBe(0);
    });

    it("leaves one shell for one car, however often it is told", () => {
        const booms = new Explosions(new THREE.Group(), "low", { groundAt: () => 0 });
        expect(booms.blast(0, 0, 0)).toBe(true);
        expect(booms.blast(1, 0, 0)).toBe(false);
        expect(booms.wrecks).toHaveLength(1);
        for (let i = 0; i < 400; i++) booms.update(0.1, () => true);
        expect(booms.wrecks).toHaveLength(1);
        booms.update(0.1, () => false);
        expect(booms.wrecks).toHaveLength(0);
    });

    it("keeps no more shells than its cap once they are out of sight", () => {
        const many = Array.from({ length: MOST_WRECKS + 3 }, () => ({ at: 0 }));
        expect(spentWrecks(many, 1, () => false)).toHaveLength(3);
        expect(spentWrecks(many, 1, () => true)).toHaveLength(0);
    });
});
