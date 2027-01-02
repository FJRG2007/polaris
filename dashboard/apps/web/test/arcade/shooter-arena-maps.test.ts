// @vitest-environment jsdom
/** Every arena map is a place: spawns stand clear inside its walls, the sides can reach each other, and it is drawn. */

import { describe, expect, it, vi } from "vitest";
import { ARENA_MAP_IDS } from "../../../arcade/engine/shooter/modes/match.js";
import { arenaMap } from "../../../arcade/engine/shooter/world/arenas.js";
import { ARENA_THEMES, buildArenaScenery } from "../../../arcade/engine/shooter/world/arena-scenery.js";

type Box = { kind: string; x: number; z: number; w: number; d: number; h: number };

const inside = (p: { x: number; z: number }, o: Box, margin: number) =>
    Math.abs(p.x - o.x) <= o.w / 2 + margin && Math.abs(p.z - o.z) <= o.d / 2 + margin;

describe.each(ARENA_MAP_IDS)("the %s arena", (id) => {
    const map = arenaMap(id);
    // A car is about 2 x 4.4, turned any way
    const cars = map.cars.map((c: { x: number; z: number }) => ({ kind: "car", x: c.x, z: c.z, w: 4.4, d: 4.4, h: 1.5 }));
    const solids: Box[] = [...map.obstacles, ...cars];

    it("spawns both sides inside the walls and clear of everything", () => {
        for (const spawn of map.spawns.flat()) {
            expect(Math.abs(spawn.x - map.hill.x)).toBeLessThan(map.half.x - 1);
            expect(Math.abs(spawn.z - map.hill.z)).toBeLessThan(map.half.z - 1);
            // Somebody comes in up to a metre off their spot, and is 0.5 wide
            expect(solids.filter((o) => inside(spawn, o, 1.5))).toEqual([]);
        }
    });

    it("has a way from one side to the other", () => {
        const [from, to] = [map.spawns[0][2]!, map.spawns[1][2]!];
        const key = (p: { x: number; z: number }) => `${Math.round(p.x)},${Math.round(p.z)}`;
        const seen = new Set([key(from)]);
        const queue = [{ x: Math.round(from.x), z: Math.round(from.z) }];
        for (const at of queue) {
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const next = { x: at.x + dx!, z: at.z + dz! };
                if (seen.has(key(next)) || solids.some((o) => o.h > 0.5 && inside(next, o, 0.4))) continue;
                seen.add(key(next));
                queue.push(next);
            }
        }
        expect(seen.has(key(to))).toBe(true);
    });

    it("lets neither side see the other from where it comes in", () => {
        type Point = { x: number; z: number };
        const blocks = (a: Point, b: Point, o: Box) => Array.from({ length: 401 }, (_, i) => i / 400)
            .some((t) => inside({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, o, 0));
        const tall = solids.filter((o) => o.h >= 1.6);
        for (const a of map.spawns[0]) for (const b of map.spawns[1]) expect(tall.some((o) => blocks(a, b, o))).toBe(true);
    });

    it("is the same from both ends and has ground to climb to", () => {
        const obstacles = map.obstacles as Box[];
        const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
        for (const o of obstacles) {
            expect(obstacles.some((p) => p.kind === o.kind && near(p.x, 2 * map.hill.x - o.x) && near(p.z, 2 * map.hill.z - o.z))).toBe(true);
        }
        expect(obstacles.some((o) => o.h > 0.4 && o.h <= 1.5)).toBe(true);
    });

    it("is built of the game's own buildings where it gives them", () => {
        const building = vi.fn(() => null);
        buildArenaScenery(map, { building, ground: () => null, prop: () => null });
        expect(building.mock.calls.length).toBeGreaterThan(40);
    });

    it("is drawn with its own textured ground and walls", () => {
        expect(Object.hasOwn(ARENA_THEMES, id)).toBe(true);
        const scenery = buildArenaScenery(map);
        const ground = scenery.getObjectByName("ArenaGround") as unknown as { material: { map: unknown } };
        expect(ground.material.map).toBeTruthy();
    });
});
