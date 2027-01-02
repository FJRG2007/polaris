/**
 * Passers-by can be shot and punched, and nobody stands inside anybody.
 */

import { describe, expect, it } from "vitest";

import * as melee from "../../../arcade/engine/shooter/combat/melee.js";
import * as civilians from "../../../arcade/engine/shooter/combat/civilians.js";
import * as hits from "../../../arcade/engine/shooter/combat/hit-resolution.js";
import * as separation from "../../../arcade/engine/shooter/characters/separation.js";

describe("a passer-by", () => {
    it("is struck by a shot aimed at them, and loses health", () => {
        const person = { health: civilians.CIVILIAN_HEALTH };
        const spheres = civilians.bodySpheres(person, 0, 0, 10, null);
        const hit = hits.resolveShot({ x: 0, y: 1.1, z: 0 }, { x: 0, y: 0, z: 1 }, 50, [], [spheres], []);
        expect(hit.kind).toBe("target");
        expect(civilians.hurtCivilian(person, 30)).toBe(false);
        expect(person.health).toBe(70);
        expect(civilians.hurtCivilian(person, 100)).toBe(true);
    });

    it("is reached by a punch", () => {
        const person = { x: 0, z: 1, health: civilians.CIVILIAN_HEALTH };
        expect(melee.meleeTarget({ x: 0, z: 0 }, { x: 0, z: 1 }, [person])).toBe(person);
        civilians.hurtCivilian(person, melee.MELEE.damage);
        expect(person.health).toBeLessThan(civilians.CIVILIAN_HEALTH);
    });

    it("has one of four natures", () => {
        expect(civilians.natureFor(0)).toBe("flee");
        expect(civilians.natureFor(0.7)).toBe("fists");
        expect(civilians.natureFor(0.99)).toBe("pistol");
    });
});

describe("two people walking into each other", () => {
    it("end at least their radii apart", () => {
        const a = { x: 0, z: 0, radius: 0.34, weight: 1 };
        const b = { x: 0.1, z: 0, radius: 0.34, weight: 1 };
        separation.separate([a, b]);
        expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeGreaterThanOrEqual(0.68 - 1e-9);
    });

    it("moves only the one this browser moves", () => {
        const other = { x: 0, z: 0, radius: 0.34, weight: 0 };
        const mine = { x: 0, z: 0, radius: 0.34, weight: 1 };
        separation.separate([other, mine]);
        expect(other).toMatchObject({ x: 0, z: 0 });
        expect(Math.hypot(mine.x, mine.z)).toBeGreaterThanOrEqual(0.68 - 1e-9);
    });
});
