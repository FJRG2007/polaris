/**
 * Fireflies: gather the dew of a hedge maze while toads hunt you. The same
 * simulation runs on the server and on a device, and is deterministic.
 *
 * A firefly never hovers: it flies on until a hedge, and the way asked for is
 * taken at the first tile where it is open. Toads take turns between keeping to
 * their corners and hunting, and each hunts its own way: Bramble goes straight
 * for the nearest firefly, Nettle aims ahead of it, Sorrel closes in from the
 * side opposite Bramble, and Thistle charges from afar but shies away up close.
 */

import { next, type Random } from "../rng";
import { TICK_RATE, TICK_SECONDS } from "../types";
import { STEPS, distances, mazeBoard, stepFrom, type Board, type MazeId } from "./boards";

export const TOADS = ["bramble", "nettle", "sorrel", "thistle"] as const;
export type Temper = (typeof TOADS)[number];

export const MAX_RUNNERS = 4;
const PACES = { calm: 0.8, normal: 1, brisk: 1.2 } as const;
/** Tiles a second on the first level. */
const RUNNER_SPEED = 5.6;
const TOAD_SPEED = 5;
const EYES_SPEED = 11;
const FRIGHT_SECONDS = 8;
const BONUS_SECONDS = 9;
const READY_TICKS = 2 * TICK_RATE;
/** How far short of a tile's middle a firefly may already cut into a turn. */
export const CORNER = 0.35;
/** Thistle loses its nerve this close to a firefly, in tiles. */
const SHY = 8;
/** Seconds of watching the corners, then of hunting, in turn. */
const WAVES = [7, 20, 6, 20, 5] as const;
const CATCH = 0.7;

export interface MazeOptions {
    readonly mode: "classic" | "coop" | "versus";
    readonly maze: MazeId;
    readonly pace: keyof typeof PACES;
    readonly lives: number;
    readonly bonus: boolean;
    readonly partners: boolean;
}

export interface Actor {
    x: number;
    y: number;
    dir: number;
    /** The turn asked for, taken at the next tile where it is open. */
    want: number;
}

export interface Runner extends Actor {
    name: string;
    bot: boolean;
    score: number;
    /** Whether it is out of this level, until the others clear it or lose. */
    out: boolean;
    /** Ticks it stands safe after being brought back. */
    safe: number;
}

export interface Toad extends Actor {
    readonly temper: Temper;
    /** A person's seat plays it; otherwise it plays itself. */
    name: string | null;
    score: number;
    fright: number;
    /** Swallowed: only its eyes are left, on their way home. */
    eyes: boolean;
    /** Ticks before it leaves the pond. */
    wait: number;
}

export type Phase = "ready" | "play" | "over";

export interface Maze {
    readonly options: MazeOptions;
    readonly board: Board;
    readonly random: Random;
    tick: number;
    level: number;
    lives: number;
    phase: Phase;
    /** Ticks left of "ready". */
    pause: number;
    readonly eaten: Set<number>;
    readonly runners: Runner[];
    readonly toads: Toad[];
    bonus: { at: number; ticks: number } | null;
    wave: number;
    waveTicks: number;
    /** How many toads this fright has given up. */
    streak: number;
    /** Who won a finished versus or classic game. */
    winner: "fireflies" | "toads" | null;
}

const at = (board: Board, actor: { x: number; y: number }): number => {
    const x = ((Math.round(actor.x) % board.width) + board.width) % board.width;
    return Math.round(actor.y) * board.width + x;
};

function place(board: Board, actor: Actor, tile: number): void {
    actor.x = tile % board.width;
    actor.y = Math.floor(tile / board.width);
    actor.dir = actor.want = 1;
}

/** The corner each toad keeps to between hunts. */
const corner = (board: Board, index: number): number => {
    const x = index % 2 ? board.width - 2 : 1;
    const y = index < 2 ? 1 : board.height - 2;
    return y * board.width + x;
};

function reset(maze: Maze): void {
    maze.phase = "ready";
    maze.pause = READY_TICKS;
    maze.wave = 0;
    maze.waveTicks = WAVES[0] * TICK_RATE;
    maze.bonus = null;
    maze.runners.forEach((runner) => {
        place(maze.board, runner, maze.board.start);
        runner.out = false;
        runner.safe = TICK_RATE;
    });
    maze.toads.forEach((toad, index) => {
        place(maze.board, toad, maze.board.pond);
        toad.fright = 0;
        toad.eyes = false;
        toad.wait = index * 3 * TICK_RATE;
    });
}

export function createMaze(options: MazeOptions, seed: number): Maze {
    const maze: Maze = {
        options,
        board: mazeBoard(options.maze),
        random: { seed },
        tick: 0,
        level: 1,
        lives: options.lives,
        phase: "ready",
        pause: 0,
        eaten: new Set(),
        runners: [],
        toads: TOADS.map((temper) => ({
            temper,
            name: null,
            score: 0,
            x: 0,
            y: 0,
            dir: 1,
            want: 1,
            fright: 0,
            eyes: false,
            wait: 0
        })),
        bonus: null,
        wave: 0,
        waveTicks: 0,
        streak: 0,
        winner: null
    };
    reset(maze);
    return maze;
}

/** Seats a firefly; its place in the list is what it is steered by. */
export function addRunner(maze: Maze, name: string, bot = false): number | null {
    if (maze.runners.length >= (maze.options.mode === "classic" ? 1 : MAX_RUNNERS)) return null;
    const runner: Runner = {
        name,
        bot,
        score: 0,
        out: false,
        safe: TICK_RATE,
        x: 0,
        y: 0,
        dir: 1,
        want: 1
    };
    place(maze.board, runner, maze.board.start);
    maze.runners.push(runner);
    return maze.runners.length - 1;
}

/** Hands a toad to a person, in versus. */
export function addHunter(maze: Maze, name: string): number | null {
    if (maze.options.mode !== "versus") return null;
    const free = maze.toads.findIndex((toad) => toad.name === null);
    if (free < 0) return null;
    maze.toads[free]!.name = name;
    return free;
}

/** A seat left: its toad plays itself again, its firefly flies on its own. */
export function release(maze: Maze, side: "runner" | "toad", index: number): void {
    if (side === "toad") {
        const toad = maze.toads[index];
        if (toad) toad.name = null;
    } else if (maze.runners[index]) maze.runners[index]!.bot = true;
}

export function steer(maze: Maze, side: "runner" | "toad", index: number, dir: number): void {
    const actor = side === "runner" ? maze.runners[index] : maze.toads[index];
    if (actor && Number.isInteger(dir) && dir >= 0 && dir < 4) actor.want = dir;
}

/** Moves an actor `length` tiles along the corridors, deciding at each tile.
 *  With `cut` it may take a turn that far ahead of the tile's middle. */
export function travel(
    board: Board,
    actor: Actor,
    length: number,
    choose?: (tile: number) => void,
    arrive?: (tile: number) => void,
    cut = 0
): void {
    let left = length;
    for (let guard = 0; left > 1e-6 && guard < 8; guard++) {
        const [dx, dy] = STEPS[actor.dir]!;
        // How far to the next tile's middle, the way it is heading
        const along = dx ? actor.x * dx : actor.y * dy;
        let gap = Math.ceil(along - 1e-6) - along;
        if (gap < 1e-6) {
            const tile = at(board, actor);
            actor.x = Math.round(actor.x);
            actor.y = Math.round(actor.y);
            choose?.(tile);
            if (stepFrom(board, tile, actor.want) >= 0) actor.dir = actor.want;
            if (stepFrom(board, tile, actor.dir) < 0) return;
            gap = 1;
        } else if (actor.want === (actor.dir + 2) % 4) {
            // Turning back needs no junction
            actor.dir = actor.want;
            continue;
        } else if (gap <= cut && (actor.want - actor.dir) % 2) {
            const x = Math.round(actor.x + dx * gap);
            const y = Math.round(actor.y + dy * gap);
            const middle = at(board, { x, y });
            if (stepFrom(board, middle, actor.want) >= 0) {
                actor.x = x;
                actor.y = y;
                actor.dir = actor.want;
                arrive?.(middle);
                continue;
            }
        }
        const moved = Math.min(gap, left);
        const [mx, my] = STEPS[actor.dir]!;
        actor.x += mx * moved;
        actor.y += my * moved;
        // Out of one side of the maze and into the other
        if (actor.x <= -0.5) actor.x += board.width;
        else if (actor.x >= board.width - 0.5) actor.x -= board.width;
        left -= moved;
        if (moved >= gap - 1e-6) arrive?.(at(board, actor));
    }
}

/** How much faster than the first level everything is. */
export const speedUp = (level: number): number => 1 + Math.min(0.5, (level - 1) * 0.07);

export const runnerSpeed = (maze: Maze): number =>
    RUNNER_SPEED * PACES[maze.options.pace] * speedUp(maze.level);

function toadSpeed(maze: Maze, toad: Toad): number {
    if (toad.eyes) return EYES_SPEED;
    const speed = TOAD_SPEED * PACES[maze.options.pace] * speedUp(maze.level);
    return toad.fright ? speed * 0.6 : speed;
}

const hunting = (maze: Maze) => maze.wave % 2 === 1 || maze.wave >= WAVES.length;

function nearestRunner(maze: Maze, from: Actor): Runner | null {
    let found: Runner | null = null;
    let best = Infinity;
    for (const runner of maze.runners) {
        if (runner.out) continue;
        const gap = Math.abs(runner.x - from.x) + Math.abs(runner.y - from.y);
        if (gap < best) {
            best = gap;
            found = runner;
        }
    }
    return found;
}

/** The tile at a point, pulled inside the maze; it may be a hedge. */
const within = (board: Board, x: number, y: number): number =>
    Math.min(board.height - 1, Math.max(0, Math.round(y))) * board.width +
    Math.min(board.width - 1, Math.max(0, Math.round(x)));

/** The tile a toad is making for, by its temper; null while frightened. */
export function toadTarget(maze: Maze, index: number): number | null {
    const { board } = maze;
    const toad = maze.toads[index]!;
    if (toad.eyes) return board.pond;
    if (toad.fright) return null;
    if (!hunting(maze)) return corner(board, index);
    const prey = nearestRunner(maze, toad);
    if (!prey) return corner(board, index);
    const here = at(board, prey);
    const [dx, dy] = STEPS[prey.dir]!;
    if (toad.temper === "nettle") return within(board, prey.x + dx * 4, prey.y + dy * 4);
    if (toad.temper === "sorrel") {
        // Bramble's place, mirrored through a point just ahead of the firefly
        const chaser = maze.toads[0]!;
        return within(board, 2 * (prey.x + dx * 2) - chaser.x, 2 * (prey.y + dy * 2) - chaser.y);
    }
    if (toad.temper === "thistle" && Math.hypot(prey.x - toad.x, prey.y - toad.y) <= SHY)
        return corner(board, index);
    return here;
}

/** A computer toad's turn at a tile: toward its target without doubling back. */
function toadTurn(maze: Maze, index: number, tile: number): void {
    const toad = maze.toads[index]!;
    const { board } = maze;
    const back = (toad.dir + 2) % 4;
    let ways = [0, 1, 2, 3].filter((dir) => dir !== back && stepFrom(board, tile, dir) >= 0);
    if (!ways.length) ways = [back];
    if (ways.length === 1) {
        toad.want = ways[0]!;
        return;
    }
    // Frightened it flees the nearest firefly
    const prey = toad.fright ? nearestRunner(maze, toad) : null;
    const goal = prey ? at(board, prey) : toadTarget(maze, index);
    if (goal === null) {
        toad.want = ways[Math.floor(next(maze.random) * ways.length)]!;
        return;
    }
    // Hunting goes by the crow's flight, so hedges can be used to shake a toad
    // off; fleeing and the way home go by the corridors
    const map = prey || toad.eyes ? distances(board, [goal]) : null;
    const score = (dir: number) => {
        const to = stepFrom(board, tile, dir);
        const away = map
            ? map[to]!
            : ((to % board.width) - (goal % board.width)) ** 2 +
              (Math.floor(to / board.width) - Math.floor(goal / board.width)) ** 2;
        return prey ? -away : away;
    };
    toad.want = ways.reduce((a, b) => (score(b) < score(a) ? b : a));
}

/** Turns a computer toad round at once: the only time one doubles back. */
function turnBack(board: Board, toad: Toad): void {
    if (toad.name !== null || toad.eyes || toad.wait) return;
    const back = (toad.dir + 2) % 4;
    const middle = Number.isInteger(toad.x) && Number.isInteger(toad.y);
    if (middle && stepFrom(board, at(board, toad), back) < 0) return;
    toad.dir = toad.want = back;
    // Just off the middle, or the choice made there would undo the turn
    if (middle) {
        const [dx, dy] = STEPS[back]!;
        toad.x += dx * 0.001;
        toad.y += dy * 0.001;
    }
}

/** A computer firefly's turn: the nearest dew by a way no toad is close to. */
function runnerTurn(maze: Maze, runner: Runner, tile: number): void {
    const { board } = maze;
    const threats = maze.toads.filter((toad) => !toad.eyes && !toad.fright && !toad.wait);
    const danger = distances(
        board,
        threats.map((toad) => at(board, toad))
    );
    const dew = distances(
        board,
        board.dew.filter((each) => !maze.eaten.has(each))
    );
    let best = runner.dir;
    let worst = -Infinity;
    for (let dir = 0; dir < 4; dir++) {
        const to = stepFrom(board, tile, dir);
        if (to < 0) continue;
        const near = danger[to]! < 0 ? 99 : danger[to]!;
        const score =
            (near < 5 ? near * 100 - 500 : 0) -
            (dew[to]! < 0 ? 99 : dew[to]!) -
            (dir === (runner.dir + 2) % 4 ? 0.5 : 0) +
            next(maze.random) * 0.2;
        if (score > worst) {
            worst = score;
            best = dir;
        }
    }
    runner.want = best;
}

function gather(maze: Maze, runner: Runner, tile: number): void {
    const { board } = maze;
    if (maze.bonus && maze.bonus.at === tile) {
        runner.score += 100 * maze.level;
        maze.bonus = null;
    }
    if (maze.eaten.has(tile) || !board.dew.includes(tile)) return;
    maze.eaten.add(tile);
    if (board.flares.has(tile)) {
        runner.score += 50;
        maze.streak = 0;
        const ticks = Math.round(Math.max(3, FRIGHT_SECONDS - maze.level) * TICK_RATE);
        for (const toad of maze.toads)
            if (!toad.eyes) {
                toad.fright = ticks;
                turnBack(board, toad);
            }
    } else runner.score += 10;
    const half = Math.floor(board.dew.length / 2);
    if (maze.options.bonus && (maze.eaten.size === half || maze.eaten.size === half + 40))
        maze.bonus = { at: board.start, ticks: BONUS_SECONDS * TICK_RATE };
}

function meet(maze: Maze): void {
    for (const runner of maze.runners) {
        if (runner.out) continue;
        for (const toad of maze.toads) {
            if (toad.eyes || Math.abs(toad.x - runner.x) + Math.abs(toad.y - runner.y) > CATCH)
                continue;
            if (toad.fright) {
                runner.score += 200 * 2 ** Math.min(3, maze.streak++);
                toad.eyes = true;
                toad.fright = 0;
            } else if (!runner.safe) {
                toad.score += 500;
                maze.lives--;
                if (maze.lives <= 0) {
                    maze.phase = "over";
                    maze.winner = "toads";
                    return;
                }
                // Alone, the level starts over; with others, only the caught one does
                if (maze.runners.length === 1) return reset(maze);
                place(maze.board, runner, maze.board.start);
                runner.safe = 3 * TICK_RATE;
                return;
            }
        }
    }
}

/** One step of the maze. */
export function step(maze: Maze): void {
    if (maze.phase === "over") return;
    maze.tick++;
    if (maze.phase === "ready") {
        if (--maze.pause <= 0) maze.phase = "play";
        return;
    }
    // The turns stand still while any toad is frightened
    const frightened = maze.toads.some((toad) => toad.fright);
    if (!frightened && maze.waveTicks > 0 && --maze.waveTicks === 0) {
        maze.wave++;
        maze.waveTicks = (WAVES[maze.wave] ?? 0) * TICK_RATE;
        // The turn of the tide: every computer toad turns back
        for (const toad of maze.toads) turnBack(maze.board, toad);
    }
    if (maze.bonus && --maze.bonus.ticks <= 0) maze.bonus = null;
    for (const runner of maze.runners) {
        if (runner.out) continue;
        if (runner.safe) runner.safe--;
        travel(
            maze.board,
            runner,
            runnerSpeed(maze) * TICK_SECONDS,
            runner.bot ? (tile) => runnerTurn(maze, runner, tile) : undefined,
            (tile) => gather(maze, runner, tile),
            CORNER
        );
    }
    meet(maze);
    if (maze.phase !== "play") return;
    maze.toads.forEach((toad, index) => {
        if (toad.wait) return void toad.wait--;
        if (toad.fright) toad.fright--;
        travel(
            maze.board,
            toad,
            toadSpeed(maze, toad) * TICK_SECONDS,
            toad.eyes || toad.name === null ? (tile) => toadTurn(maze, index, tile) : undefined,
            (tile) => {
                if (toad.eyes && tile === maze.board.pond) {
                    toad.eyes = false;
                    toad.wait = TICK_RATE;
                }
            }
        );
    });
    meet(maze);
    if (maze.phase === "play" && maze.eaten.size === maze.board.dew.length) {
        if (maze.options.mode === "versus") {
            maze.phase = "over";
            maze.winner = "fireflies";
            return;
        }
        maze.level++;
        maze.eaten.clear();
        reset(maze);
    }
}
