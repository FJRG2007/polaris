import { describe, expect, it } from "vitest";
import * as sim from "../../../../arcade/src/lib/live/maze/sim";
import { MAZES, distances, mazeBoard, stepFrom } from "../../../../arcade/src/lib/live/maze/boards";

const OPTIONS: sim.MazeOptions = {
    mode: "classic",
    maze: "orchard",
    pace: "normal",
    lives: 3,
    bonus: true,
    partners: true
};

const tile = (maze: sim.Maze, x: number, y: number) => y * maze.board.width + x;

function playing(options: Partial<sim.MazeOptions> = {}) {
    const maze = sim.createMaze({ ...OPTIONS, ...options }, 5);
    sim.addRunner(maze, "me");
    while (maze.phase === "ready") sim.step(maze);
    return maze;
}

describe("the mazes", () => {
    it.each(MAZES)("%s is one piece, and every drop of dew can be reached", (id) => {
        const board = mazeBoard(id);
        const reach = distances(board, [board.start]);
        expect(board.dew.filter((each) => reach[each]! < 0)).toEqual([]);
        expect(reach[board.pond]).toBeGreaterThan(0);
        expect(board.flares.size).toBeGreaterThanOrEqual(4);
    });
});

describe("moving", () => {
    it("never walks into a hedge, and leads round the open ends", () => {
        const maze = playing();
        const runner = maze.runners[0]!;
        for (let tick = 0; tick < 300; tick++) {
            sim.steer(maze, "runner", 0, (tick >> 4) % 4);
            sim.step(maze);
            const at = tile(maze, ((Math.round(runner.x) % 19) + 19) % 19, Math.round(runner.y));
            expect(maze.board.walls[at]).toBe(false);
        }
        const actor = { x: 0, y: 9, dir: 1, want: 1 };
        sim.travel(maze.board, actor, 2);
        expect(actor.x).toBeCloseTo(17);
    });

    it("refuses a direction that is not one", () => {
        const maze = playing();
        sim.steer(maze, "runner", 0, 9);
        sim.steer(maze, "runner", 0, 1.5);
        expect(maze.runners[0]!.want).toBe(1);
    });
});

describe("each toad hunts its own way", () => {
    function hunt() {
        const maze = playing();
        maze.wave = 1;
        const runner = maze.runners[0]!;
        Object.assign(runner, { x: 1, y: 3, dir: 3 });
        for (const toad of maze.toads) Object.assign(toad, { x: 17, y: 18, wait: 0 });
        return maze;
    }

    it("Bramble straight at it, Nettle ahead of it", () => {
        const maze = hunt();
        expect(sim.toadTarget(maze, 0)).toBe(tile(maze, 1, 3));
        expect(sim.toadTarget(maze, 1)).toBe(tile(maze, 5, 3));
    });

    it("Sorrel opposite Bramble, Thistle shy up close", () => {
        const maze = hunt();
        Object.assign(maze.toads[0]!, { x: 3, y: 5 });
        expect(sim.toadTarget(maze, 2)).toBe(tile(maze, 3, 1));
        expect(sim.toadTarget(maze, 3)).toBe(tile(maze, 1, 3));
        Object.assign(maze.toads[3]!, { x: 3, y: 3 });
        expect(sim.toadTarget(maze, 3)).toBe(tile(maze, 17, 18));
    });

    it("keeps to the corners between hunts", () => {
        const maze = hunt();
        maze.wave = 0;
        expect(sim.toadTarget(maze, 0)).toBe(tile(maze, 1, 1));
        expect(sim.toadTarget(maze, 1)).toBe(tile(maze, 17, 1));
    });
});

describe("meeting", () => {
    function onto(maze: sim.Maze) {
        const runner = maze.runners[0]!;
        runner.safe = 0;
        Object.assign(maze.toads[0]!, { x: runner.x, y: runner.y, wait: 100 });
    }

    it("costs a life, and the last one ends the game", () => {
        const maze = playing({ lives: 2 });
        onto(maze);
        sim.step(maze);
        expect(maze.lives).toBe(1);
        expect(maze.phase).toBe("ready");
        while (maze.phase === "ready") sim.step(maze);
        onto(maze);
        sim.step(maze);
        expect(maze.phase).toBe("over");
        expect(maze.winner).toBe("toads");
    });

    it("sends a frightened toad home as eyes, for points", () => {
        const maze = playing();
        const runner = maze.runners[0]!;
        const [flare] = maze.board.flares;
        const left = stepFrom(maze.board, flare!, 3);
        Object.assign(runner, { x: left % 19, y: Math.floor(left / 19), dir: 1, want: 1 });
        for (let tick = 0; tick < 6; tick++) sim.step(maze);
        expect(maze.toads[0]!.fright).toBeGreaterThan(0);
        const score = runner.score;
        onto(maze);
        sim.step(maze);
        expect(maze.toads[0]!.eyes).toBe(true);
        expect(runner.score).toBeGreaterThanOrEqual(score + 200);
        expect(maze.lives).toBe(3);
    });
});

describe("levels and versus", () => {
    const clear = (maze: sim.Maze) => {
        for (const each of maze.board.dew) maze.eaten.add(each);
        for (const toad of maze.toads) toad.wait = 1000;
        sim.step(maze);
    };

    it("goes faster on the next level", () => {
        const maze = playing();
        const before = sim.runnerSpeed(maze);
        clear(maze);
        expect(maze.level).toBe(2);
        expect(sim.runnerSpeed(maze)).toBeGreaterThan(before);
    });

    it("lets people take toads in versus only, and gives the fireflies the win", () => {
        expect(sim.addHunter(playing({ mode: "coop" }), "t")).toBeNull();
        const maze = playing({ mode: "versus" });
        expect([0, 1, 2, 3, 4].map(() => sim.addHunter(maze, "t"))).toEqual([0, 1, 2, 3, null]);
        clear(maze);
        expect(maze.winner).toBe("fireflies");
    });

    it("holds one firefly in classic and four together", () => {
        expect(sim.addRunner(playing(), "two")).toBeNull();
        const maze = playing({ mode: "coop" });
        expect([1, 2, 3, 4].map(() => sim.addRunner(maze, "x"))).toEqual([1, 2, 3, null]);
    });
});

describe("computer fireflies", () => {
    it.each(MAZES)("play a game in %s to its end, the same way from one seed", (id) => {
        const run = () => {
            const maze = sim.createMaze({ ...OPTIONS, mode: "versus", maze: id }, 99);
            sim.addRunner(maze, "bot", true);
            let ticks = 0;
            while (maze.phase !== "over" && ticks++ < 20 * 600) sim.step(maze);
            return [maze.phase, maze.winner, ticks, maze.runners[0]!.score] as const;
        };
        const first = run();
        expect(first[0]).toBe("over");
        expect(first[3]).toBeGreaterThan(200);
        expect(run()).toEqual(first);
    });
});

/** Keeps the toads in the pond, out of the firefly's way. */
const hold = (maze: sim.Maze) => maze.toads.forEach((toad) => (toad.wait = 10_000));

describe("flying", () => {
    it("never stops by itself, only at a hedge", () => {
        const maze = playing();
        hold(maze);
        const runner = maze.runners[0]!;
        for (let tick = 0; tick < 200; tick++) {
            const before = [runner.x, runner.y];
            sim.step(maze);
            if (runner.x !== before[0] || runner.y !== before[1]) continue;
            expect(Number.isInteger(runner.x) && Number.isInteger(runner.y)).toBe(true);
            const here = tile(maze, runner.x, runner.y);
            expect(stepFrom(maze.board, here, runner.dir)).toBe(-1);
        }
    });

    it("keeps flying and holds a turn until the junction where it is open", () => {
        const board = mazeBoard("orchard");
        // Leftward along the second row: down is hedged until the column at x = 5
        const actor = { x: 8, y: 1, dir: 1, want: 2 };
        sim.travel(board, actor, 2);
        expect(actor).toMatchObject({ x: 6, y: 1, dir: 1 });
        sim.travel(board, actor, 2);
        expect(actor).toMatchObject({ x: 5, y: 2, dir: 2 });
    });

    it("cuts a corner asked for just before it, and turns back at once", () => {
        const board = mazeBoard("orchard");
        const actor = { x: 5.3, y: 1, dir: 1, want: 2 };
        sim.travel(board, actor, 0.25, undefined, undefined, sim.CORNER);
        expect(actor).toMatchObject({ x: 5, y: 1.25, dir: 2 });
        actor.want = 0;
        sim.travel(board, actor, 0.25);
        expect(actor).toMatchObject({ x: 5, y: 1, dir: 0 });
    });

    it.each(MAZES)("has a way round the sides in %s", (id) => {
        const board = mazeBoard(id);
        const open = [...Array(board.height).keys()].filter((y) => !board.walls[y * board.width]);
        expect(open.length).toBeGreaterThan(0);
    });
});

describe("guarding and hunting", () => {
    it("switches on the timer, turning the toads round", () => {
        const maze = playing();
        const toad = maze.toads[0]!;
        Object.assign(toad, { x: 3, y: 1, dir: 1, want: 1, wait: 0 });
        maze.waveTicks = 1;
        sim.step(maze);
        expect(maze.wave).toBe(1);
        expect(toad.dir).toBe(3);
        expect(toad.x).toBeGreaterThan(3);
        maze.waveTicks = 1;
        sim.step(maze);
        expect(maze.wave).toBe(2);
        expect(toad.dir).toBe(1);
    });

    it("holds the timer while a toad is frightened", () => {
        const maze = playing();
        Object.assign(maze.toads[0]!, { fright: 3, wait: 0 });
        const left = maze.waveTicks;
        sim.step(maze);
        expect(maze.waveTicks).toBe(left);
    });
});

describe("frightened toads", () => {
    it("give 200, 400, 800 and 1600, and go home to recover", () => {
        const maze = playing();
        const runner = maze.runners[0]!;
        const [flare] = maze.board.flares;
        const beside = stepFrom(maze.board, flare!, 3);
        hold(maze);
        Object.assign(runner, { x: beside % 19, y: Math.floor(beside / 19), dir: 1, want: 1 });
        for (let tick = 0; tick < 6; tick++) sim.step(maze);
        expect(maze.toads.every((toad) => toad.fright > 0)).toBe(true);
        const points = maze.toads.map((toad) => {
            runner.safe = 0;
            Object.assign(toad, { x: runner.x, y: runner.y });
            const score = runner.score;
            const gathered = maze.eaten.size;
            sim.step(maze);
            expect(toad.eyes).toBe(true);
            return runner.score - score - (maze.eaten.size - gathered) * 10;
        });
        expect(points).toEqual([200, 400, 800, 1600]);
        const toad = maze.toads[0]!;
        toad.wait = 0;
        for (let tick = 0; tick < 200 && toad.eyes; tick++) sim.step(maze);
        expect(toad.eyes).toBe(false);
        expect(toad.fright).toBe(0);
    });
});
