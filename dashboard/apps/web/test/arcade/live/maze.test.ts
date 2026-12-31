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

    it("Sorrel to where the most dew is left, Thistle only when close", () => {
        const maze = hunt();
        for (const each of maze.board.dew)
            if (Math.floor(each / maze.board.width) < 10) maze.eaten.add(each);
        const guarded = sim.toadTarget(maze, 2)!;
        expect(Math.floor(guarded / maze.board.width)).toBeGreaterThanOrEqual(10);
        expect(sim.toadTarget(maze, 3)).toBeNull();
        Object.assign(maze.toads[3]!, { x: 3, y: 3 });
        expect(sim.toadTarget(maze, 3)).toBe(tile(maze, 1, 3));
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
