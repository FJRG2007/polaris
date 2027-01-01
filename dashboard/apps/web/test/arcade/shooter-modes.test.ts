/**
 * Skyline Roam's game modes as plain data: which settings are a match, the arena games' scoring, the battle royale's
 * drop and circle, the arena maps and the solid runs of fences and walls.
 */

import { describe, expect, it } from "vitest";
import { arenaMap } from "../../../arcade/engine/shooter/world/arenas.js";
import { wallSolids, withinBox } from "../../../arcade/engine/shooter/world/solids.js";
import { parseArenaMode, readSettings } from "../../../arcade/engine/shooter/modes/match.js";
import { DROP, createDiver, stepDiver, zoneAt } from "../../../arcade/engine/shooter/modes/royale.js";
import { ARENA_RULES, arenaKill, arenaTick, createArena } from "../../../arcade/engine/shooter/modes/arena.js";

const map = arenaMap("yard");
const nobody = () => null;

describe("the settings of a match", () => {
    it("knows the open city, every team size and every arena game", () => {
        expect(readSettings({ mode: "free" }).mode).toBe("free");
        expect(readSettings({ mode: "squads" }).mode).toBe("squads");
        expect(parseArenaMode("elim@docks")).toEqual({ game: "elim", map: "docks" });
        expect(readSettings({ mode: "gun@auto" }).mode).toBe("gun@auto");
    });

    it("falls back for anything else", () => {
        for (const mode of ["ctf", "ctf@moon", "golf@yard", "ctf@yard@x"]) expect(readSettings({ mode }).mode).toBe("solo");
    });

    it("fits the call's mode field", () => {
        for (const game of Object.keys(ARENA_RULES)) {
            for (const id of ["yard", "docks", "court"]) expect(`${game}@${id}`.length).toBeLessThanOrEqual(16);
        }
    });
});

describe("the arena games", () => {
    it("gives team deathmatch to the first side to the target", () => {
        const arena = createArena("tdm", map);
        for (let i = 0; i < ARENA_RULES.tdm.target; i++) {
            arena.entrants[1]!.state = "active";
            arenaKill(arena, 1, 0);
        }
        expect(arena.result).toMatchObject({ won: true, you: 20, them: 0 });
    });

    it("counts a gun game takedown towards the next weapon and nothing for a fall", () => {
        const arena = createArena("gun", map);
        arena.entrants[1]!.state = "active";
        arenaKill(arena, 1, 0);
        arenaKill(arena, 0, null);
        expect(arena.entrants[0]!.kills).toBe(1);
        expect(arena.score.reduce((a: number, b: number) => a + b, 0)).toBe(1);
    });

    it("brings a fallen player back where the game respawns", () => {
        const arena = createArena("ffa", map);
        arenaKill(arena, 0, 3);
        expect(arena.entrants[0]!.state).toBe("down");
        arenaTick(arena, 5, nobody);
        expect(arena.entrants[0]!.state).toBe("active");
    });

    it("scores a captured flag carried home", () => {
        const arena = createArena("ctf", map);
        const [own, theirs] = arena.flags;
        let at = { x: theirs!.x, z: theirs!.z };
        const where = (id: number) => (id === 0 ? at : null);
        arenaTick(arena, 0.1, where);
        expect(theirs!.holder).toBe(0);
        at = { x: own!.home.x, z: own!.home.z };
        arenaTick(arena, 0.1, where);
        expect(arena.score).toEqual([1, 0]);
        expect(theirs!.holder).toBeNull();
    });

    it("scores the hill only for a side holding it alone", () => {
        const arena = createArena("koth", map);
        const middle = { x: arena.hill!.x, z: arena.hill!.z };
        arenaTick(arena, 2, (id) => (id === 0 ? middle : null));
        expect(arena.score).toEqual([2, 0]);
        arena.entrants[1]!.state = "active";
        arenaTick(arena, 2, (id) => (id < 2 ? middle : null));
        expect(arena.score).toEqual([2, 0]);
    });

    it("ends an elimination round when a side is gone, and puts everybody back", () => {
        const arena = createArena("elim", map);
        for (const e of arena.entrants) e.state = "active";
        for (const id of [1, 3, 5, 7]) arenaKill(arena, id, 0);
        expect(arenaTick(arena, 0.1, nobody)).toBe("round");
        expect(arena.score).toEqual([1, 0]);
        expect(arena.entrants.map((e: { state: string }) => e.state)).not.toContain("out");
    });

    it("calls a draw when time runs out level", () => {
        const arena = createArena("tdm", map);
        arenaTick(arena, ARENA_RULES.tdm.seconds, nobody);
        expect(arena.result).toMatchObject({ draw: true, won: false });
    });
});

describe("the battle royale", () => {
    const center = { x: 0, z: 0 };

    it("jumps when asked, opens the parachute and lands", () => {
        const diver = createDiver(center);
        const idle = { jump: false, x: 0, z: 0 };
        stepDiver(diver, 0.1, 5, center, { ...idle, jump: true }, () => 0);
        expect(diver.phase).toBe("fall");
        const seen = new Set<string>();
        for (let i = 0; i < 600 && diver.phase !== "landed"; i++) seen.add(stepDiver(diver, 0.1, 6, center, idle, () => 0).phase);
        expect([...seen]).toEqual(["fall", "glide", "landed"]);
        expect(diver.y).toBe(0);
    });

    it("throws out whoever never jumps at the end of the route", () => {
        const diver = stepDiver(createDiver(center), 0.1, DROP.seconds, center, { jump: false }, () => 0);
        expect(diver.phase).toBe("fall");
    });

    it("closes the circle over time", () => {
        expect(zoneAt(0).r).toBeGreaterThan(zoneAt(150).r);
        expect(zoneAt(10_000)).toMatchObject({ closing: false, in: 0 });
    });
});

describe("the arena maps and solid runs", () => {
    it("are three walled layouts with both sides' spawns inside", () => {
        for (const id of ["yard", "docks", "court"]) {
            const { half, spawns, obstacles, flags } = arenaMap(id);
            expect(obstacles.filter((o: { kind: string }) => o.kind === "boundary")).toHaveLength(4);
            for (const p of [...spawns.flat(), ...flags]) expect(Math.abs(p.z)).toBeLessThan(half.z);
        }
    });

    it("turns a fence's run into a solid along it", () => {
        const [solid] = wallSolids([[0, 0, 10, 10]], 0, 1);
        expect(withinBox(solid!, 5, 5)).toBe(true);
        expect(withinBox(solid!, 7, 3)).toBe(false);
    });
});
