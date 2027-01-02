/**
 * One running game of any kind behind one face, so an online room and a game
 * on this device seat people, take their input and draw the same way.
 */

import * as arena from "./arena/sim";
import * as mazeSim from "./maze/sim";
import * as snakeSim from "./snake/sim";
import { snakeFrame, type SnakeFrame } from "./snake/view";
import type { LiveInput, LiveKind } from "./types";
import type { HouseRules } from "../party/rules/options";
import { arenaFrame, newView, type ArenaFrame } from "./arena/view";
import { mazeFrame, newMazeView, type MazeFrame } from "./maze/view";

export type Side = "swimmer" | "runner" | "toad" | "ribbon";
export interface Seat {
    readonly side: Side;
    readonly index: number;
}
export type Frame = ArenaFrame | MazeFrame | SnakeFrame;

export interface LiveGame {
    readonly kind: LiveKind;
    /** Bodies the server has to move for it, counted against its budget. */
    readonly weight: number;
    /** A new seat, or null where there is no place left. */
    join(name: string, hunter?: boolean): Seat | null;
    leave(seat: Seat): void;
    /** The computer plays the seat while its player is away (`on`), or gives it
     *  back to them under `name`. */
    standIn(seat: Seat, on: boolean, name: string): void;
    input(seat: Seat, input: LiveInput): void;
    step(): void;
    /** A view of its own for one screen; null watches without playing. */
    viewer(seat: Seat | null): () => Frame;
    /** Over, and waiting for somebody to start it again. */
    over(): boolean;
    again(): void;
}

function tidepool(rules: HouseRules, seed: number): LiveGame {
    const world = arena.createArena(rules as unknown as arena.ArenaOptions, seed);
    const humans = () => [...world.players.values()].filter((player) => !player.bot).length;
    return {
        kind: "tidepool",
        get weight() {
            return world.players.size;
        },
        join(name) {
            if (humans() >= arena.MAX_HUMANS) return null;
            return { side: "swimmer", index: arena.addPlayer(world, name).id };
        },
        leave: (seat) => arena.removePlayer(world, seat.index),
        standIn(seat, on) {
            const player = world.players.get(seat.index);
            if (player) player.bot = on;
        },
        input: (seat, input) => arena.setInput(world, seat.index, input),
        step: () => arena.step(world),
        viewer(seat) {
            const state = newView();
            return () => arenaFrame(world, state, seat?.index ?? 0);
        },
        over: () => false,
        again: () => undefined
    };
}

function fireflies(rules: HouseRules, seed: number): LiveGame {
    const options = rules as unknown as mazeSim.MazeOptions;
    let world = mazeSim.createMaze(options, seed);
    let started = 0;
    // Outside classic a computer firefly keeps a lone player company, and in
    // versus there is always somebody for the toads to hunt
    if (options.mode === "versus" || (options.mode === "coop" && options.partners))
        mazeSim.addRunner(world, "Lumi", true);
    const game: LiveGame = {
        kind: "fireflies",
        weight: 8,
        join(name, hunter) {
            if (hunter) {
                const index = mazeSim.addHunter(world, name);
                return index === null ? null : { side: "toad", index };
            }
            // A new firefly while there is room, unless the computer's were only
            // standing in; else the person takes over one the computer flies
            const bot = world.runners.findIndex((runner) => runner.bot);
            const added = bot >= 0 && !options.partners ? null : mazeSim.addRunner(world, name);
            if (added !== null) return { side: "runner", index: added };
            if (bot < 0) return null;
            world.runners[bot]!.bot = false;
            world.runners[bot]!.name = name;
            return { side: "runner", index: bot };
        },
        leave: (seat) => mazeSim.release(world, seat.side === "toad" ? "toad" : "runner", seat.index),
        standIn(seat, on, name) {
            // A toad with no name is the computer's
            const toad = seat.side === "toad" ? world.toads[seat.index] : null;
            if (toad) toad.name = on ? null : name;
            const runner = seat.side === "runner" ? world.runners[seat.index] : null;
            if (runner) runner.bot = on;
        },
        input(seat, input) {
            if (input.dir !== undefined)
                mazeSim.steer(world, seat.side === "toad" ? "toad" : "runner", seat.index, input.dir);
        },
        step: () => mazeSim.step(world),
        viewer(seat) {
            let state = newMazeView();
            let seen = started;
            const me =
                seat && (seat.side === "runner" || seat.side === "toad")
                    ? { side: seat.side, index: seat.index }
                    : null;
            return () => {
                if (seen !== started) {
                    seen = started;
                    state = newMazeView();
                }
                return mazeFrame(world, state, me);
            };
        },
        over: () => world.phase === "over",
        again() {
            const before = world;
            world = mazeSim.createMaze(options, (before.random.seed + 1) | 0);
            for (const runner of before.runners) mazeSim.addRunner(world, runner.name, runner.bot);
            before.toads.forEach((toad, index) => (world.toads[index]!.name = toad.name));
            started++;
        }
    };
    return game;
}

function snakes(rules: HouseRules, seed: number): LiveGame {
    const options = rules as unknown as snakeSim.SnakeOptions;
    let world = snakeSim.createSnakes(options, seed);
    return {
        kind: "snake",
        weight: 4,
        join(name) {
            const index = snakeSim.addSnake(world, name);
            return index === null ? null : { side: "ribbon", index };
        },
        leave: (seat) => snakeSim.releaseSnake(world, seat.index),
        standIn(seat, on) {
            const snake = world.snakes[seat.index];
            if (snake && !snake.gone) snake.bot = on;
        },
        input(seat, input) {
            if (input.dir !== undefined) snakeSim.steerSnake(world, seat.index, input.dir);
        },
        step: () => snakeSim.stepSnakes(world),
        viewer: (seat) => () => snakeFrame(world, seat?.index ?? null),
        over: () => world.phase === "over",
        again() {
            const before = world;
            world = snakeSim.createSnakes({ ...options, rival: false }, (before.seed + 1) | 0);
            // Everyone keeps their seat
            for (const snake of before.snakes) snakeSim.addSnake(world, snake.name, snake.bot);
            // Freed only once all are seated, so nobody moves up into a gap
            for (const [seat, snake] of before.snakes.entries())
                if (snake.gone) snakeSim.releaseSnake(world, seat);
        }
    };
}

const GAMES = { tidepool, fireflies, snake: snakes } as const;

export const createGame = (kind: LiveKind, rules: HouseRules, seed: number): LiveGame =>
    GAMES[kind](rules, seed);
