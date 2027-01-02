/** How many hits everybody takes up close, so no weapon drifts into one-shotting or into never finishing. */

import { describe, expect, it } from "vitest";
import { HEALTH } from "../../../arcade/engine/shooter/combat/balance.js";
import { damageAt } from "../../../arcade/engine/shooter/combat/ballistics.js";
import { MELEE } from "../../../arcade/engine/shooter/combat/melee.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";

const TARGETS = { passerby: HEALTH.passerby, police: HEALTH.police, gunman: HEALTH.gunman, player: HEALTH.player + HEALTH.shield };

// Body shots (a shotgun's, whole blasts) at 3 m: [fewest, most] per target, in TARGETS' order
const RANGES: Record<string, [number, number][]> = {
    pistol: [[4, 5], [6, 7], [7, 8], [8, 9]],
    smg: [[6, 7], [9, 10], [11, 12], [13, 14]],
    rifle: [[3, 4], [4, 5], [5, 6], [6, 7]],
    shotgun: [[2, 2], [2, 2], [2, 2], [3, 3]]
};

describe("shots to take somebody down", () => {
    for (const [id, ranges] of Object.entries(RANGES)) {
        it(`with the ${id}`, () => {
            const weapon = NEW_YORK_THEME.weapons[id as keyof typeof NEW_YORK_THEME.weapons];
            const shot = damageAt(weapon, 3, "body") * weapon.pellets;
            Object.values(TARGETS).forEach((health, i) => {
                const needed = Math.ceil(health / Math.round(shot));
                expect(needed).toBeGreaterThanOrEqual(ranges[i]![0]);
                expect(needed).toBeLessThanOrEqual(ranges[i]![1]);
                // Nobody soaks a full magazine, and one round to the head is never enough
                expect(needed).toBeLessThanOrEqual(weapon.magazine);
                if (weapon.pellets === 1) expect(damageAt(weapon, 1, "head")).toBeLessThan(health);
            });
        });
    }

    it("with fists", () => {
        expect(Math.ceil(HEALTH.passerby / MELEE.damage)).toBeLessThanOrEqual(10);
        expect(MELEE.damage).toBeLessThanOrEqual(15);
    });
});

// [weapon, close, mid, long] body shots to take a passer-by down, a shotgun's as whole blasts
const BY_RANGE = [["pistol", 5, 5, 9], ["smg", 7, 7, 15], ["rifle", 4, 4, 5], ["shotgun", 2, 2, 5]] as const;

describe("a weapon over distance", () => {
    it.each(BY_RANGE)("the %s weakens past its own range", (id, close, mid, long) => {
        const weapon = NEW_YORK_THEME.weapons[id];
        const needed = (metres: number) => Math.ceil(HEALTH.passerby / Math.round(damageAt(weapon, metres, "body") * weapon.pellets));
        const at = id === "shotgun" ? [3, 17, 25] : id === "rifle" ? [3, 60, 180] : [3, 25, 70];
        expect(at.map(needed)).toEqual([close, mid, long]);
    });
});
