/** Ribbon run: moving, growing, the two kinds of edge, rivals and rooms. */

import { describe, expect, it } from "vitest";
import * as sim from "../../../../arcade/src/lib/live/snake/sim";
import { createGame } from "../../../../arcade/src/lib/live/game";
import { parseLiveOptions } from "../../../../arcade/src/lib/live/options";
import type { SnakeFrame } from "../../../../arcade/src/lib/live/snake/view";

const options = (more: Record<string, string | boolean> = {}) =>
    parseLiveOptions("snake", more) as unknown as sim.SnakeOptions;

function playing(more: Record<string, string | boolean> = {}, players = 1) {
    const world = sim.createSnakes(options(more), 7);
    for (let seat = 0; seat < players; seat++) sim.addSnake(world, `P${seat}`);
    for (let tick = 0; tick < sim.READY_TICKS; tick++) sim.stepSnakes(world);
    return world;
}

/** Steps until seat 0 has moved once, or the game is over. */
function move(world: sim.SnakeWorld) {
    const head = world.snakes[0]!.body[0];
    while (world.phase !== "over" && world.snakes[0]!.body[0] === head) sim.stepSnakes(world);
}

describe("a ribbon", () => {
    it("moves, cannot turn back, and grows on a seed", () => {
        const world = playing();
        const head = world.snakes[0]!.body[0]!;
        sim.steerSnake(world, 0, 1);
        world.food = head + 1;
        move(world);
        expect(world.snakes[0]!.body).toHaveLength(4);
        expect(world.snakes[0]!.body[0]).toBe(head + 1);
        expect(world.snakes[0]!.score).toBe(1);
        expect(world.food).not.toBe(head + 1);
        expect(sim.moveTicks(world, 20)).toBeLessThan(sim.moveTicks(world, 0));
    });

    it("ends at a wall, or comes back from the other side", () => {
        const walls = playing();
        for (let step = 0; step < sim.WIDTH; step++) move(walls);
        expect(walls.phase).toBe("over");
        expect(walls.winner).toBeNull();
        const wrap = playing({ walls: "wrap" });
        for (let step = 0; step < sim.WIDTH; step++) move(wrap);
        expect(wrap.snakes[0]!.alive).toBe(true);
    });

    it("gives the game to the one still moving", () => {
        const world = playing({}, 2);
        sim.steerSnake(world, 0, 0);
        while (world.phase !== "over") sim.stepSnakes(world);
        expect(world.winner).toBe(1);
    });

    it("can have a computer's rival, seated after the person", () => {
        const world = playing({ rival: true, color: "sky" });
        expect(world.snakes.map((snake) => [snake.bot, snake.color])).toEqual([
            [false, 2],
            [true, 3]
        ]);
    });
});

describe("a room's garden", () => {
    it("seats four, never lays one on another and keeps seats over another go", () => {
        const game = createGame("snake", parseLiveOptions("snake", {})!, 3);
        const seats = ["a", "b", "c", "d"].map((name) => game.join(name)!);
        expect(game.join("e")).toBeNull();
        const frame = () => game.viewer(seats[2]!)() as SnakeFrame;
        const cells = frame().ribbons.flatMap((ribbon) => ribbon.body);
        expect(new Set(cells).size).toBe(cells.length);
        game.leave(seats[0]!);
        while (!game.over()) game.step();
        game.again();
        expect(frame().me).toBe(2);
        expect(frame().ribbons.map((ribbon) => ribbon.seat)).toEqual([1, 2, 3]);
    });
});
