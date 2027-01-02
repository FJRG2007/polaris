/** How many hits everybody takes up close, so no weapon drifts into one-shotting or into never finishing. */

import { describe, expect, it } from "vitest";
import { HEALTH } from "../../../arcade/engine/shooter/combat/balance.js";
import { botAccuracy, damageAt } from "../../../arcade/engine/shooter/combat/ballistics.js";
import { resolveDropping } from "../../../arcade/engine/shooter/combat/hit-resolution.js";
import { MELEE } from "../../../arcade/engine/shooter/combat/melee.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";

const TARGETS = { passerby: HEALTH.passerby, police: HEALTH.police, gunman: HEALTH.gunman, player: HEALTH.player + HEALTH.shield };

// Body shots (a shotgun's, whole blasts) at 3 m: [fewest, most] per target, in TARGETS' order
const RANGES: Record<string, [number, number][]> = {
    pistol: [[4, 5], [6, 7], [7, 8], [8, 9]],
    smg: [[6, 7], [9, 10], [11, 12], [13, 14]],
    rifle: [[3, 4], [4, 5], [5, 6], [6, 7]],
    shotgun: [[2, 2], [2, 2], [2, 2], [3, 3]],
    sniper: [[2, 2], [3, 3], [3, 3], [3, 3]]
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
                // A sniper's round to the head does end somebody without a vest or a shield
                if (weapon.pellets === 1 && !(id === "sniper" && health <= HEALTH.police)) expect(damageAt(weapon, 1, "head")).toBeLessThan(health);
            });
        });
    }

    it("with fists", () => {
        expect(Math.ceil(HEALTH.passerby / MELEE.damage)).toBeLessThanOrEqual(10);
        expect(MELEE.damage).toBeLessThanOrEqual(15);
    });
});

// [weapon, close, mid, long] body shots to take a passer-by down, a shotgun's as whole blasts
const BY_RANGE = [["pistol", 5, 5, 9], ["smg", 7, 7, 13], ["rifle", 4, 4, 5], ["shotgun", 2, 4, 6]] as const;

describe("the sniper rifle", () => {
    const { sniper, rifle } = NEW_YORK_THEME.weapons;

    it("doubles and more on the head, and reaches past every other weapon", () => {
        const ratio = damageAt(sniper, 50, "head") / damageAt(sniper, 50, "body");
        expect(ratio).toBeGreaterThanOrEqual(2);
        expect(ratio).toBeLessThanOrEqual(2.5);
        expect(sniper.range).toBeGreaterThan(rifle.range);
    });

    it("flies straight at first, then falls under its line", () => {
        const origin = { x: 0, y: 1.6, z: 0 };
        const dir = { x: 0, y: 0, z: 1 };
        const at = (z: number, y: number) => [{ id: 1, alive: true, parts: [{ part: "body", x: 0, y, z, radius: 0.3 }] }];
        const hits = (targets: ReturnType<typeof at>) => resolveDropping(origin, dir, sniper.range, [], targets, [], sniper.drop).kind;
        expect(hits(at(100, 1.6))).toBe("target");
        expect(hits(at(320, 1.6))).toBe("none");
        const fallen = 4.9 * ((320 - sniper.drop.from) / sniper.drop.speed) ** 2;
        expect(hits(at(320, 1.6 - fallen))).toBe("target");
    });
});

describe("how well a bot aims", () => {
    it("drops with distance, a moving target and its own feet", () => {
        const still = botAccuracy({ distance: 10 });
        expect(botAccuracy({ distance: 60 })).toBeLessThan(still);
        expect(botAccuracy({ distance: 10, targetSpeed: 8 })).toBeLessThan(still);
        expect(botAccuracy({ distance: 10, moving: true })).toBeLessThan(still);
    });
});

describe("a weapon over distance", () => {
    it.each(BY_RANGE)("the %s weakens past its own range", (id, close, mid, long) => {
        const weapon = NEW_YORK_THEME.weapons[id];
        const needed = (metres: number) => Math.ceil(HEALTH.passerby / Math.round(damageAt(weapon, metres, "body") * weapon.pellets));
        const at = id === "shotgun" ? [3, 17, 25] : id === "rifle" ? [3, 60, 180] : [3, 25, 70];
        expect(at.map(needed)).toEqual([close, mid, long]);
    });
});
