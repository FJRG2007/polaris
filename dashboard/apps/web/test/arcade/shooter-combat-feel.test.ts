/**
 * The fight's feel as data: what a round does by distance and body part, the shield and health it takes, the numbers it
 * leaves floating, what the HUD says, how a crouch holds, and that Skyline Roam's guns kick.
 */

import { describe, expect, it } from "vitest";

import { hudState } from "../../../arcade/engine/shooter/ui/hud-state.js";
import { screenPoint } from "../../../arcade/engine/shooter/ui/screen-point.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";
import * as numbers from "../../../arcade/engine/shooter/combat/damage-numbers.js";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { crouchProfile, staysCrouched } from "../../../arcade/engine/shooter/player/player-rules.js";
import { damageAt, falloffAt, isCritical } from "../../../arcade/engine/shooter/combat/ballistics.js";
import { createVitals, applyDamage, regenerate } from "../../../arcade/engine/shooter/combat/vitals.js";
import { createWeaponState, pullTrigger, recoverRecoil } from "../../../arcade/engine/shooter/combat/weapons.js";

const { pistol, smg, rifle, shotgun } = NEW_YORK_THEME.weapons;

describe("damage", () => {
    it("falls off between a weapon's own distances", () => {
        const curve = { start: 10, end: 30, min: 0.2 };
        expect([0, 10, 20, 30, 90].map((d) => falloffAt(d, curve))).toEqual([1, 1, 0.6, 0.2, 0.2]);
    });

    it("keeps the shotgun short and the rifle long", () => {
        expect(damageAt(shotgun, 28, "body") / shotgun.damage).toBeCloseTo(0.2);
        expect(damageAt(rifle, 60, "body")).toBe(rifle.damage);
    });

    it("rewards the head and forgives a limb, a leg included", () => {
        for (const weapon of [pistol, smg, rifle, shotgun]) {
            expect(damageAt(weapon, 1, "head")).toBeGreaterThan(damageAt(weapon, 1, "body"));
            expect(damageAt(weapon, 1, "limb")).toBeLessThan(damageAt(weapon, 1, "body"));
            expect(damageAt(weapon, 1, "legs")).toBe(damageAt(weapon, 1, "limb"));
        }
    });

    it("is critical on a head close enough to lose nothing", () => {
        expect(isCritical(rifle, 10, "head")).toBe(true);
        expect(isCritical(rifle, 100, "head")).toBe(false);
        expect(isCritical(rifle, 10, "body")).toBe(false);
    });
});

describe("health and shield", () => {
    it("spends the shield first, then the health, and says when they are down", () => {
        const vitals = createVitals();
        expect(applyDamage(vitals, 130, 0)).toEqual({ absorbed: 100, lost: 30, dead: false });
        expect([vitals.shield, vitals.health]).toEqual([0, 70]);
        expect(applyDamage(vitals, 500, 1).dead).toBe(true);
        regenerate(vitals, 1, 100);
        expect(vitals.health).toBe(0);
    });

    it("heals after a while, the shield later, and never past full", () => {
        const vitals = createVitals();
        applyDamage(vitals, 150, 0);
        regenerate(vitals, 1, 6);
        expect([vitals.health, vitals.shield]).toEqual([58, 0]);
        regenerate(vitals, 100, 10);
        expect([vitals.health, vitals.shield]).toEqual([100, 100]);
    });
});

describe("damage numbers", () => {
    const hit = (target: object, amount: number, head = false) => ({
        target, amount, head, critical: head, point: { x: 1, y: 2, z: 3 }
    });

    it("adds up one blast on one target, and keeps targets apart", () => {
        const list = numbers.createDamageNumbers();
        const one = {};
        numbers.addDamageNumber(list, hit(one, 14), 0);
        numbers.addDamageNumber(list, hit(one, 21, true), 0);
        numbers.addDamageNumber(list, hit({}, 9), 0);
        const [first, second] = numbers.liveDamageNumbers(list, 0);
        expect(first).toMatchObject({ amount: 35, color: "#ffb020", size: 30, opacity: 1, y: 2 });
        expect(second).toMatchObject({ amount: 9, color: "#fff", size: 19 });
    });

    it("rises, fades and goes, and never piles up without limit", () => {
        const list = numbers.createDamageNumbers();
        for (let i = 0; i < 40; i++) numbers.addDamageNumber(list, hit({}, 5), 0);
        expect(list).toHaveLength(numbers.DAMAGE_NUMBER.limit);
        const later = numbers.liveDamageNumbers(list, 0.8)[0]!;
        expect(later.y).toBeGreaterThan(2);
        expect(later.opacity).toBeLessThan(1);
        expect(numbers.liveDamageNumbers(list, 1)).toEqual([]);
    });
});

describe("screen point", () => {
    it("places what is ahead and drops what is behind, whichever way depth runs", () => {
        for (const reversed of [false, true]) {
            const camera = {
                matrixWorldInverse: new THREE.Matrix4(),
                projectionMatrix: new THREE.Matrix4().makePerspective(-0.1, 0.1, 0.05, -0.05, 0.1, 1000, THREE.WebGPUCoordinateSystem, reversed)
            };
            const at = (z: number) => screenPoint({ x: 0, y: 0, z }, camera, 800, 400, new THREE.Vector3());
            expect(at(-10)).toEqual({ x: 400, y: 200 });
            expect(at(10)).toBeNull();
        }
    });
});

describe("HUD", () => {
    it("shows both bars and five slots, the one in hand marked", () => {
        const vitals = createVitals();
        applyDamage(vitals, 40.5, 0);
        const inventory = { pistol: createWeaponState(pistol), rifle: createWeaponState(rifle) };
        const state = hudState({ vitals, order: NEW_YORK_THEME.order, inventory, current: "rifle", time: 0 });
        expect(state.shield).toEqual({ value: 60, max: 100, ratio: 0.6 });
        expect(state.health).toEqual({ value: 100, max: 100, ratio: 1 });
        expect(state.slots.map((slot) => slot.id)).toEqual(["pistol", null, "rifle", null, null]);
        expect(state.slots[2]).toMatchObject({ selected: true, magazine: 30, reserve: 120, reloading: false });
    });
});

describe("crouch", () => {
    it("stands on a fresh sprint, not on one already held", () => {
        expect(staysCrouched(true, false, false)).toBe(true);
        expect(staysCrouched(true, true, true)).toBe(true);
        expect(staysCrouched(true, true, false)).toBe(false);
        expect(staysCrouched(false, false, false)).toBe(false);
    });

    it("brings the eyes down and makes a smaller mark", () => {
        expect(crouchProfile(0, 1.6)).toEqual({ eye: 1.6, hitChance: 1 });
        const down = crouchProfile(1, 1.6);
        expect(down.eye).toBeLessThan(1.3);
        expect(down.hitChance).toBeCloseTo(0.6);
    });
});

describe("recoil", () => {
    it("kicks every gun a little, and settles back", () => {
        for (const weapon of [pistol, smg, rifle, shotgun]) {
            const state = createWeaponState(weapon);
            const shot = pullTrigger(state, 1, { down: true, random: () => 0.5 })!;
            expect(shot.recoil!.pitch).toBeGreaterThanOrEqual(0.008);
            expect(shot.recoil!.pitch).toBeLessThanOrEqual(0.06);
            expect(state.recoilPitch).toBeGreaterThan(0);
            for (let i = 0; i < 120; i++) recoverRecoil(state, 1 / 60);
            expect([state.recoilPitch, state.bloom]).toEqual([0, 0]);
        }
        expect(shotgun.recoil).toBeGreaterThan(rifle.recoil);
    });
});
