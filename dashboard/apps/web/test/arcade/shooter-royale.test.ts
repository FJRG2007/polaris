/**
 * The last-team-standing rules of the shooter engine: where bots appear, whom they fight, who wins, what the chests
 * hold, when the supply drop falls, and that Ctrl crouches.
 */

import { describe, expect, it } from "vitest";
import { canonical, bindings } from "../../../arcade/engine/shooter/input/keybindings.js";
import { SPAWN_RULES, findSpawnPoint } from "../../../arcade/engine/shooter/combat/spawning.js";
import { createCrewMember, pickTarget } from "../../../arcade/engine/shooter/combat/combat-ai.js";
import {
    AMMO_BOXES,
    CHEST_TABLES,
    RARITIES,
    ammoOf,
    cellContent,
    rollChest
} from "../../../arcade/engine/shooter/combat/loot.js";
import {
    MATCH_MODES,
    createMatch,
    eliminate,
    enter,
    nextEntrant,
    readSettings,
    teamsAlive
} from "../../../arcade/engine/shooter/modes/match.js";
import {
    DROP,
    createDropSchedule,
    pickDropSpot,
    takeDrop,
    updateDrop
} from "../../../arcade/engine/shooter/world/supply-drop.js";

/** A repeatable stand-in for Math.random. */
function seeded(seed = 7) {
    let state = seed;
    return () => {
        state = (state * 16807) % 2147483647;
        return state / 2147483647;
    };
}

describe("where a hostile appears", () => {
    const player = { x: 0, z: 0 };
    const forward = { x: 0, z: 1 };

    it("is never near the player nor in their sight when there is cover", () => {
        const random = seeded();
        for (let i = 0; i < 200; i++) {
            // Everything ahead is in plain view, everything behind is hidden
            const at = findSpawnPoint({
                player,
                forward,
                random,
                blocked: () => false,
                visible: (_x, z) => z > 0
            })!;
            expect(Math.hypot(at.x, at.z)).toBeGreaterThanOrEqual(SPAWN_RULES.minDistance);
            expect(at.z).toBeLessThanOrEqual(0);
        }
    });

    it("is far and behind on open ground, and nowhere at all when every spot is walled in", () => {
        const random = seeded(3);
        for (let i = 0; i < 100; i++) {
            const at = findSpawnPoint({
                player,
                forward,
                random,
                blocked: () => false,
                visible: () => true
            })!;
            expect(Math.hypot(at.x, at.z)).toBeGreaterThanOrEqual(SPAWN_RULES.openDistance - 0.001);
            expect(at.z / Math.hypot(at.x, at.z)).toBeLessThanOrEqual(
                Math.cos((SPAWN_RULES.viewHalfAngle * Math.PI) / 180)
            );
        }
        expect(
            findSpawnPoint({ player, forward, random, blocked: () => true, visible: () => false })
        ).toBeNull();
    });
});

describe("whom a bot fights", () => {
    const bot = Object.assign(createCrewMember(1, 0, 0), { team: 1 });
    const mate = { x: 2, z: 0, team: 1, alive: true };
    const down = { x: 3, z: 0, team: 2, alive: false };
    const hidden = { x: 5, z: 0, team: 2, alive: true };
    const other = { x: 20, z: 0, team: 3, alive: true };
    const player = { x: 30, z: 0, team: 0, alive: true };
    const canSee = (_from: unknown, to: unknown) => to !== hidden;

    it("takes the nearest enemy in sight, bot or player", () => {
        expect(pickTarget(bot, [player, mate, down, hidden, other], canSee)).toBe(other);
        expect(pickTarget(bot, [player, mate], canSee)).toBe(player);
    });

    it("keeps its target unless another is clearly nearer, and sees nobody past its sight", () => {
        expect(pickTarget(bot, [other, player], canSee, player)).toBe(other);
        expect(pickTarget(bot, [{ ...other, x: 28 }, player], canSee, player)).toBe(player);
        expect(pickTarget(bot, [{ ...other, x: 400 }], canSee)).toBeNull();
    });
});

describe("a match", () => {
    it("fills every team with bots around the player", () => {
        for (const [mode, rules] of Object.entries(MATCH_MODES)) {
            const match = createMatch({ mode });
            expect(match.entrants).toHaveLength(rules.players);
            expect(match.entrants.filter((e) => e.team === 0)).toHaveLength(rules.size);
            expect(teamsAlive(match)).toBe(rules.players / rules.size);
        }
    });

    it("brings the player's team in first and never more hostiles than the mode allows", () => {
        const match = createMatch({ mode: "squads" });
        const order = [];
        for (let next = nextEntrant(match); next; next = nextEntrant(match)) {
            order.push(next.team);
            enter(match, next.id);
        }
        expect(order.slice(0, 3)).toEqual([0, 0, 0]);
        expect(order.filter((team) => team !== 0)).toHaveLength(MATCH_MODES.squads.cap);
        eliminate(match, match.entrants.find((e) => e.team === 1)!.id);
        expect(nextEntrant(match)?.state).toBe("reserve");
    });

    it("is won by the last team standing, reserves included", () => {
        const match = createMatch({ mode: "duos" });
        for (const e of match.entrants.filter((each) => each.team > 1)) eliminate(match, e.id);
        expect(match.result).toBeNull();
        eliminate(match, 0);
        // The teammate fights on
        expect(match.result).toBeNull();
        eliminate(match, 2);
        expect(eliminate(match, 3)).toEqual({ won: true, place: 1 });
    });

    it("is lost when the player's whole team is out, with the place it earned", () => {
        const match = createMatch({ mode: "solo" });
        for (const id of [1, 2, 3]) eliminate(match, id);
        expect(eliminate(match, 0)).toEqual({ won: false, place: MATCH_MODES.solo.players - 3 });
    });

    it("reads whatever was saved as settings that exist", () => {
        expect(readSettings(null)).toEqual({ mode: "solo", difficulty: "normal" });
        expect(readSettings({ mode: "constructor", difficulty: "x" })).toEqual({
            mode: "solo",
            difficulty: "normal"
        });
        expect(readSettings({ mode: "free", difficulty: "hard" })).toEqual({
            mode: "free",
            difficulty: "hard"
        });
    });
});

describe("loot", () => {
    const weapons = {
        pistol: { model: "pistol" },
        rifle: { model: "rifle" },
        shotgun: { model: "shotgun" }
    };

    it("gives weapons of the chest's rarities with the ammo they take", () => {
        const random = seeded(11);
        for (const [type, table] of Object.entries(CHEST_TABLES)) {
            for (let i = 0; i < 50; i++) {
                const items = rollChest(type, weapons, random);
                const guns = items.filter((item) => item.kind === "weapon");
                expect(guns).toHaveLength(table.weapons);
                for (const gun of guns) {
                    if (gun.kind !== "weapon") continue;
                    expect(Object.keys(table.weights)).toContain(gun.rarity);
                    const kind = ammoOf(weapons[gun.weapon as keyof typeof weapons]);
                    expect(items.some((item) => item.kind === "ammo" && item.ammo === kind)).toBe(
                        true
                    );
                }
            }
        }
        expect(RARITIES.legendary.damage).toBeGreaterThan(RARITIES.common.damage);
    });

    it("places the same finds in the same cells of a match, each kind somewhere", () => {
        const found = new Set<string>();
        for (let i = -20; i < 20; i++) {
            for (let j = -20; j < 20; j++) {
                const item = cellContent(i, j, 5);
                expect(cellContent(i, j, 5)).toEqual(item);
                if (item) found.add(item.type);
            }
        }
        expect([...found].sort()).toEqual([...Object.keys(AMMO_BOXES), "common", "rare"].sort());
    });
});

describe("the supply drop", () => {
    it("appears on schedule, falls, lands, and comes again once taken", () => {
        const schedule = createDropSchedule(0);
        const spot = () => ({ x: 1, z: 2 });
        expect(updateDrop(schedule, DROP.first - 1, 1, spot)).toBeNull();
        expect(updateDrop(schedule, DROP.first, 1, spot)).toBe("announce");
        expect(schedule.drop).toMatchObject({ height: DROP.height, landedAt: null });
        const fall = DROP.height / DROP.speed;
        expect(updateDrop(schedule, DROP.first + fall, fall, spot)).toBe("landed");
        takeDrop(schedule, 100);
        expect(schedule.drop).toBeNull();
        expect(schedule.nextAt).toBe(100 + DROP.interval);
    });

    it("lands on open ground within walking distance, or waits", () => {
        const at = pickDropSpot({
            center: { x: 0, z: 0 },
            blocked: (x) => x < 0,
            random: seeded(5)
        })!;
        expect(at.x).toBeGreaterThanOrEqual(2);
        expect(Math.hypot(at.x, at.z)).toBeLessThanOrEqual(DROP.maxDistance);
        const schedule = createDropSchedule(0);
        expect(updateDrop(schedule, DROP.first, 1, () => null)).toBeNull();
        expect(schedule.nextAt).toBe(DROP.first + 5);
    });
});

describe("Ctrl", () => {
    it("is a second crouch key beside C, unless it was bound to something else", () => {
        bindings.reset();
        expect(canonical("ControlLeft")).toBe("KeyC");
        expect(canonical("ControlRight")).toBe("KeyC");
        expect(canonical("KeyC")).toBe("KeyC");
        bindings.bind("sprint", "ControlLeft");
        expect(canonical("ControlLeft")).toBe("ShiftLeft");
        bindings.reset();
    });
});
