import { describe, expect, it } from "vitest";
import * as sim from "../../../../arcade/src/lib/live/arena/sim";
import { arenaFrame, newView } from "../../../../arcade/src/lib/live/arena/view";

const OPTIONS: sim.ArenaOptions = {
    mode: "endless",
    minutes: 1,
    teams: false,
    bots: 0,
    size: "medium",
    hazards: false
};

/** An empty pool with two swimmers put where the test wants them. */
function duel(options: Partial<sim.ArenaOptions> = {}) {
    const arena = sim.createArena({ ...OPTIONS, ...options }, 7);
    const a = sim.addPlayer(arena, "a");
    const b = sim.addPlayer(arena, "b");
    Object.assign(a.cells[0]!, { x: 1000, y: 1000 });
    Object.assign(b.cells[0]!, { x: 2000, y: 2000 });
    // Past the grace a creature has on coming in
    a.safeUntil = b.safeUntil = 0;
    return { arena, a, b };
}

const snapshot = (arena: sim.Arena) =>
    JSON.stringify([arena.tick, [...arena.players.values()], [...arena.food.values()], arena.hazards]);

describe("the pool is deterministic", () => {
    it("replays the same from one seed and one input log", () => {
        const run = () => {
            const arena = sim.createArena({ ...OPTIONS, bots: 15, hazards: true }, 42);
            const me = sim.addPlayer(arena, "me");
            for (let tick = 0; tick < 400; tick++) {
                sim.setInput(arena, me.id, {
                    x: Math.cos(tick / 30),
                    y: Math.sin(tick / 30),
                    split: tick % 97 === 0,
                    eject: tick % 41 === 0
                });
                sim.step(arena);
            }
            return snapshot(arena);
        };
        expect(run()).toBe(run());
    });
});

describe("eating", () => {
    it("needs to be a quarter heavier and over most of the prey", () => {
        const eater = { x: 0, y: 0, mass: 125 };
        expect(sim.swallows(eater, { x: 10, y: 0, mass: 100 })).toBe(true);
        expect(sim.swallows(eater, { x: 10, y: 0, mass: 101 })).toBe(false);
        expect(sim.swallows(eater, { x: 44, y: 0, mass: 100 })).toBe(false);
    });

    it("takes the prey's mass, and the prey comes back later", () => {
        const { arena, a, b } = duel();
        a.cells[0]!.mass = 200;
        Object.assign(b.cells[0]!, { x: 1005, y: 1000 });
        sim.step(arena);
        expect(b.cells).toHaveLength(0);
        expect(sim.massOf(a)).toBeGreaterThanOrEqual(219);
        for (let tick = 0; tick < 70; tick++) sim.step(arena);
        expect(b.cells).toHaveLength(1);
    });

    it("cannot eat one that has just come in, until its grace is over", () => {
        const { arena, a, b } = duel();
        a.cells[0]!.mass = 200;
        b.safeUntil = arena.tick + sim.SAFE_TICKS;
        Object.assign(b.cells[0]!, { x: 1005, y: 1000 });
        sim.step(arena);
        expect(b.cells).toHaveLength(1);
        for (let tick = 0; tick <= sim.SAFE_TICKS && b.cells.length; tick++) {
            Object.assign(b.cells[0]!, { x: a.cells[0]!.x + 5, y: a.cells[0]!.y });
            sim.step(arena);
        }
        expect(b.cells).toHaveLength(0);
    });

    it("never takes a teammate", () => {
        const { arena, a, b } = duel({ teams: true });
        const mate = { ...b, team: a.team };
        arena.players.set(b.id, mate);
        a.cells[0]!.mass = 200;
        Object.assign(mate.cells[0]!, { x: 1005, y: 1000 });
        sim.step(arena);
        expect(mate.cells).toHaveLength(1);
    });

    it("grows on pellets", () => {
        const { arena, a } = duel();
        const pellet = [...arena.food.values()][0]!;
        Object.assign(a.cells[0]!, { x: pellet.x, y: pellet.y });
        sim.step(arena);
        expect(sim.massOf(a)).toBeGreaterThan(sim.START_MASS);
        expect(arena.food.has(pellet.id)).toBe(false);
    });
});

describe("splitting and merging", () => {
    it("halves each cell heavy enough, up to sixteen, and joins them again", () => {
        const { arena, a } = duel();
        a.cells[0]!.mass = 2000;
        for (let press = 0; press < 8; press++) {
            sim.setInput(arena, a.id, { x: 0, y: 0, split: true });
            sim.step(arena);
        }
        expect(a.cells).toHaveLength(sim.MAX_CELLS);
        for (let tick = 0; tick < 1500 && a.cells.length > 1; tick++) sim.step(arena);
        expect(a.cells).toHaveLength(1);
        expect(sim.massOf(a)).toBeGreaterThan(1500);
    });

    it("spits a blob that costs more than it feeds", () => {
        const { arena, a } = duel();
        a.cells[0]!.mass = 100;
        sim.setInput(arena, a.id, { x: 1, y: 0, eject: true });
        sim.step(arena);
        expect(arena.blobs).toBe(1);
        expect(sim.massOf(a)).toBeLessThan(100 - sim.EJECT_COST + 2);
    });

    it("lets an urchin burst a big creature, and not a small one", () => {
        const { arena, a, b } = duel();
        arena.hazards.push(
            { id: 9001, x: 1000, y: 1000, vx: 0, vy: 0, kind: "urchin" },
            { id: 9002, x: 2000, y: 2000, vx: 0, vy: 0, kind: "urchin" }
        );
        a.cells[0]!.mass = 800;
        sim.step(arena);
        expect(a.cells.length).toBeGreaterThan(4);
        expect(b.cells).toHaveLength(1);
    });
});

describe("input cannot cheat", () => {
    it("moves no faster than the size allows, whatever is sent", () => {
        const { arena, a } = duel();
        const before = a.cells[0]!.x;
        sim.setInput(arena, a.id, { x: 1e9, y: Number.NaN });
        sim.step(arena);
        expect(a.cells[0]!.x - before).toBeLessThanOrEqual(sim.speedOf(sim.START_MASS) / 20 + 1e-6);
    });

    it("makes the bigger the slower", () => {
        expect(sim.speedOf(1000)).toBeLessThan(sim.speedOf(20));
    });
});

describe("interest management", () => {
    it("sends only what is near, then only what changed", () => {
        const { arena, a, b } = duel();
        const view = newView();
        const first = arenaFrame(arena, view, a.id);
        const ids = first.add.map((each) => each[0]);
        expect(ids).toContain(a.cells[0]!.id);
        expect(ids).not.toContain(b.cells[0]!.id);
        expect(first.add.length).toBeLessThan(arena.food.size / 4);
        const second = arenaFrame(arena, view, a.id);
        expect(second.add).toHaveLength(0);
        expect(second.full).toBeUndefined();
        Object.assign(b.cells[0]!, { x: 1100, y: 1000 });
        expect(arenaFrame(arena, view, a.id).add.map((each) => each[0])).toContain(b.cells[0]!.id);
        Object.assign(b.cells[0]!, { x: 3000, y: 3000 });
        expect(arenaFrame(arena, view, a.id).gone).toContain(b.cells[0]!.id);
    });
});

describe("rounds", () => {
    it("end with a winner when only the computer plays, and start again", () => {
        const arena = sim.createArena({ ...OPTIONS, mode: "rounds", bots: 10 }, 3);
        for (let tick = 0; tick < 60 * 20; tick++) sim.step(arena);
        expect(arena.winner).toMatch(/^Bot /);
        for (let tick = 0; tick < 9 * 20; tick++) sim.step(arena);
        expect(arena.winner).toBeNull();
        expect(arena.rounds).toBe(1);
    });
});

describe("the tick budget", () => {
    it("moves 50 players and 100 bots, and frames every player, inside a tick", () => {
        const arena = sim.createArena({ ...OPTIONS, bots: 100, size: "large", hazards: true }, 11);
        const people = Array.from({ length: 50 }, (_, at) => sim.addPlayer(arena, `p${at}`));
        const views = people.map(() => newView());
        for (let tick = 0; tick < 100; tick++) sim.step(arena);
        people.forEach((each, at) => arenaFrame(arena, views[at]!, each.id));
        let stepping = 0;
        let framing = 0;
        let bytes = 0;
        const TICKS = 200;
        for (let tick = 0; tick < TICKS; tick++) {
            people.forEach((each, at) =>
                sim.setInput(arena, each.id, { x: Math.cos(at + tick / 40), y: Math.sin(at) })
            );
            const start = performance.now();
            sim.step(arena);
            const stepped = performance.now();
            const frames = people.map((each, at) => JSON.stringify(arenaFrame(arena, views[at]!, each.id)));
            framing += performance.now() - stepped;
            stepping += stepped - start;
            bytes += frames.reduce((sum, frame) => sum + frame.length, 0);
        }
        const step = stepping / TICKS;
        const frame = framing / TICKS;
        console.log(
            `arena tick: step ${step.toFixed(2)} ms, 50 frames ${frame.toFixed(2)} ms,`,
                `${(((bytes / TICKS / 50) * 20) / 1024).toFixed(1)} KiB/s a player`
        );
        // A tick is 50 ms; the bound is generous so a busy runner does not flake
        expect(step + frame).toBeLessThan(40);
    });
});

describe("the computer", () => {
    it("gives up a chase after a while and leaves the creature alone for a time", () => {
        const arena = sim.createArena({ ...OPTIONS, bots: 1 }, 5);
        const bot = [...arena.players.values()].find((player) => player.bot)!;
        const me = sim.addPlayer(arena, "me");
        me.safeUntil = 0;
        bot.cells[0]!.mass = 400;
        let chasedOnce = false;
        let gaveUp = false;
        for (let tick = 0; tick < 20 * 20 && !gaveUp; tick++) {
            // Keep the prey just in sight, out of reach, so only patience ends the chase
            Object.assign(me.cells[0]!, { x: bot.cells[0]!.x + 200, y: bot.cells[0]!.y });
            sim.step(arena);
            if (bot.chase?.prey === me.id) chasedOnce = true;
            if (bot.chase && bot.chase.restUntil > arena.tick) gaveUp = true;
        }
        expect(chasedOnce).toBe(true);
        expect(gaveUp).toBe(true);
    });
});
