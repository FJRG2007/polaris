/**
 * The tide pool: creatures that grow by eating. The same simulation runs on the
 * server for an online room and on a device for a game against the computer. It
 * is deterministic: a seed and the inputs given at each step replay it exactly.
 */

import { Grid } from "./grid";
import { think } from "./bots";
import { between, next, type Random } from "../rng";
import { TICK_RATE, TICK_SECONDS, type LiveInput } from "../types";

export const MAX_HUMANS = 50;
export const MAX_BOTS = 100;
export const MAX_CELLS = 16;
export const START_MASS = 20;
export const SPLIT_MASS = 36;
export const EJECT_COST = 16;
export const EJECT_MASS = 12;
export const URCHIN_MASS = 220;
export const PELLET_RADIUS = 7;
export const BLOB_RADIUS = 13;
export const URCHIN_RADIUS = 46;
export const WHIRLPOOL_RADIUS = 130;
/** How much heavier a creature must be to swallow another. */
export const EAT_RATIO = 1.25;
export const TEAMS = 3;
const MAX_MASS = 20_000;
const MAX_BLOBS = 300;
const EJECT_EVERY = 3;
const RESPAWN_TICKS = 3 * TICK_RATE;
/** How long a creature that just came in cannot be eaten, so it is not swallowed before it can move. */
export const SAFE_TICKS = 3 * TICK_RATE;
const REST_TICKS = 8 * TICK_RATE;
const SIZES = { small: 2400, medium: 3600, large: 5200 } as const;

export const radiusOf = (mass: number): number => Math.sqrt(mass) * 4;
/** Units a second: the bigger, the slower. */
export const speedOf = (mass: number): number => 620 * mass ** -0.3;

export interface Cell {
    readonly id: number;
    readonly owner: number;
    x: number;
    y: number;
    mass: number;
    /** A shove that dies away: a split, a burst. */
    vx: number;
    vy: number;
    /** The tick it may join its siblings again. */
    mergeAt: number;
}

export interface Food {
    readonly id: number;
    x: number;
    y: number;
    mass: number;
    vx: number;
    vy: number;
    /** A blob somebody spat out, drawn and swallowed differently from a pellet. */
    readonly blob: boolean;
    readonly hue: number;
}

export interface Hazard {
    readonly id: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    /** An urchin bursts a big creature; a whirlpool drains whoever sits in it. */
    readonly kind: "urchin" | "whirlpool";
}

export interface Swimmer {
    readonly id: number;
    name: string;
    readonly hue: number;
    readonly team: number;
    /** Also set while the computer plays it for a player who dropped. */
    bot: boolean;
    cells: Cell[];
    x: number;
    y: number;
    split: boolean;
    eject: boolean;
    ejectedAt: number;
    /** While it has no cells, the tick it comes back. */
    backAt: number;
    /** Until this tick it cannot be eaten: it has only just come in. */
    safeUntil: number;
    /** The computer's pursuit: whom it chases, until when, and when it will chase again. */
    chase?: { prey: number; until: number; restUntil: number };
}

export interface ArenaOptions {
    readonly mode: "endless" | "rounds";
    readonly minutes: number;
    readonly teams: boolean;
    readonly bots: number;
    readonly size: keyof typeof SIZES;
    readonly hazards: boolean;
}

export interface Arena {
    readonly options: ArenaOptions;
    readonly size: number;
    readonly random: Random;
    tick: number;
    nextId: number;
    readonly players: Map<number, Swimmer>;
    readonly food: Map<number, Food>;
    /** Pellets and resting blobs, kept up to date as they come and go. */
    readonly foodGrid: Grid<Food>;
    /** Every cell, rebuilt each step. */
    readonly cellGrid: Grid<Cell>;
    /** Blobs still flying, which are in no bucket until they rest. */
    readonly moving: Set<Food>;
    hazards: Hazard[];
    pellets: number;
    blobs: number;
    /** When the running round ends, and who won the one that just did. */
    endsAt: number;
    restUntil: number;
    winner: string | null;
    rounds: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const spot = (arena: Arena) => ({
    x: between(arena.random, 40, arena.size - 40),
    y: between(arena.random, 40, arena.size - 40)
});

function addFood(arena: Arena, food: Omit<Food, "id">): Food {
    const made = { ...food, id: arena.nextId++ };
    arena.food.set(made.id, made);
    if (made.vx || made.vy) arena.moving.add(made);
    else arena.foodGrid.add(made);
    if (made.blob) arena.blobs++;
    else arena.pellets++;
    return made;
}

function removeFood(arena: Arena, food: Food): void {
    if (!arena.food.delete(food.id)) return;
    if (!arena.moving.delete(food)) arena.foodGrid.remove(food);
    if (food.blob) arena.blobs--;
    else arena.pellets--;
}

export const pelletTarget = (size: number): number => Math.min(2_000, Math.round(size ** 2 / 9_000));

function sprinkle(arena: Arena, at: number): void {
    const target = pelletTarget(arena.size);
    for (let count = 0; count < at && arena.pellets < target; count++)
        addFood(arena, {
            ...spot(arena),
            mass: 1,
            vx: 0,
            vy: 0,
            blob: false,
            hue: Math.floor(next(arena.random) * 360)
        });
}

const hazard = (arena: Arena, kind: Hazard["kind"]): Hazard => ({
    id: arena.nextId++,
    ...spot(arena),
    vx: 0,
    vy: 0,
    kind
});

export function createArena(options: ArenaOptions, seed: number): Arena {
    const size = SIZES[options.size];
    const arena: Arena = {
        options,
        size,
        random: { seed },
        tick: 0,
        nextId: 1,
        players: new Map(),
        food: new Map(),
        foodGrid: new Grid(160),
        cellGrid: new Grid(240),
        moving: new Set(),
        hazards: [],
        pellets: 0,
        blobs: 0,
        endsAt: options.mode === "rounds" ? options.minutes * 60 * TICK_RATE : 0,
        restUntil: 0,
        winner: null,
        rounds: 0
    };
    sprinkle(arena, pelletTarget(size));
    if (options.hazards) {
        for (let index = 0; index < Math.round(size / 300); index++)
            arena.hazards.push(hazard(arena, "urchin"));
        for (let index = 0; index < Math.round(size / 1_600); index++)
            arena.hazards.push(hazard(arena, "whirlpool"));
    }
    for (let index = 0; index < Math.min(MAX_BOTS, options.bots); index++)
        addPlayer(arena, `Bot ${index + 1}`, true);
    return arena;
}

function spawn(arena: Arena, player: Swimmer): void {
    // The roomiest of a few spots, so nobody starts inside a bigger one
    let best = spot(arena);
    let room = -Infinity;
    for (let tries = 0; tries < 6; tries++) {
        const at = spot(arena);
        let nearest = Infinity;
        for (const other of arena.players.values())
            for (const cell of other.cells)
                nearest = Math.min(
                    nearest,
                    Math.hypot(cell.x - at.x, cell.y - at.y) - radiusOf(cell.mass)
                );
        if (nearest > room) {
            room = nearest;
            best = at;
        }
    }
    player.cells = [
        { id: arena.nextId++, owner: player.id, ...best, mass: START_MASS, vx: 0, vy: 0, mergeAt: 0 }
    ];
    player.split = false;
    player.eject = false;
    player.safeUntil = arena.tick + SAFE_TICKS;
}

export function addPlayer(arena: Arena, name: string, bot = false): Swimmer {
    const id = arena.nextId++;
    const counts = Array.from({ length: TEAMS }, () => 0);
    for (const other of arena.players.values()) if (other.team >= 0) counts[other.team]!++;
    const team = arena.options.teams ? counts.indexOf(Math.min(...counts)) : -1;
    const player: Swimmer = {
        id,
        name,
        hue: team >= 0 ? (team * 360) / TEAMS : Math.floor(next(arena.random) * 360),
        team,
        bot,
        cells: [],
        x: 0,
        y: 0,
        split: false,
        eject: false,
        ejectedAt: -EJECT_EVERY,
        backAt: 0,
        safeUntil: 0
    };
    arena.players.set(id, player);
    spawn(arena, player);
    return player;
}

export function removePlayer(arena: Arena, id: number): void {
    arena.players.delete(id);
}

/** What a player wants from the next step. The way is cut to a length of one, so
 *  no input moves anyone faster than their size allows. */
export function setInput(arena: Arena, id: number, input: LiveInput): void {
    const player = arena.players.get(id);
    if (!player) return;
    const x = Number.isFinite(input.x) ? input.x! : 0;
    const y = Number.isFinite(input.y) ? input.y! : 0;
    const length = Math.max(1, Math.hypot(x, y));
    player.x = x / length;
    player.y = y / length;
    if (input.split) player.split = true;
    if (input.eject) player.eject = true;
}

export const massOf = (player: Swimmer): number =>
    player.cells.reduce((sum, cell) => sum + cell.mass, 0);

const mergeDelay = (mass: number) => Math.round((10 + mass * 0.01) * TICK_RATE);

function heading(player: Swimmer): [number, number] {
    const length = Math.hypot(player.x, player.y);
    return length > 0.05 ? [player.x / length, player.y / length] : [1, 0];
}

/** A new cell of `mass` thrown off `from`, the way it is shoved. */
function fling(
    arena: Arena,
    player: Swimmer,
    from: Cell,
    mass: number,
    dx: number,
    dy: number
): void {
    from.mass -= mass;
    from.mergeAt = arena.tick + mergeDelay(from.mass);
    player.cells.push({
        id: arena.nextId++,
        owner: player.id,
        x: from.x + dx * radiusOf(from.mass) * 0.5,
        y: from.y + dy * radiusOf(from.mass) * 0.5,
        mass,
        vx: dx * 780,
        vy: dy * 780,
        mergeAt: arena.tick + mergeDelay(mass)
    });
}

export function split(arena: Arena, player: Swimmer): void {
    const [dx, dy] = heading(player);
    for (const cell of [...player.cells].sort((a, b) => b.mass - a.mass)) {
        if (player.cells.length >= MAX_CELLS) return;
        if (cell.mass >= SPLIT_MASS) fling(arena, player, cell, cell.mass / 2, dx, dy);
    }
}

function eject(arena: Arena, player: Swimmer): void {
    if (arena.tick - player.ejectedAt < EJECT_EVERY) return;
    player.ejectedAt = arena.tick;
    const [dx, dy] = heading(player);
    for (const cell of player.cells) {
        if (cell.mass < SPLIT_MASS || arena.blobs >= MAX_BLOBS) continue;
        cell.mass -= EJECT_COST;
        const out = radiusOf(cell.mass) + 14;
        addFood(arena, {
            x: clamp(cell.x + dx * out, 0, arena.size),
            y: clamp(cell.y + dy * out, 0, arena.size),
            mass: EJECT_MASS,
            vx: dx * 640,
            vy: dy * 640,
            blob: true,
            hue: player.hue
        });
    }
}

/** An urchin under a big creature bursts it into as many pieces as it may hold. */
function burst(arena: Arena, player: Swimmer, cell: Cell): void {
    const pieces = Math.min(MAX_CELLS - player.cells.length, 7);
    const share = cell.mass / (pieces + 1);
    const turn = next(arena.random) * Math.PI * 2;
    for (let index = 0; index < pieces; index++) {
        const angle = turn + (index * Math.PI * 2) / pieces;
        fling(arena, player, cell, share, Math.cos(angle), Math.sin(angle));
    }
}

function move(arena: Arena, player: Swimmer): void {
    const size = arena.size;
    let cx = 0;
    let cy = 0;
    for (const cell of player.cells) {
        cx += cell.x / player.cells.length;
        cy += cell.y / player.cells.length;
    }
    const throttle = Math.min(1, Math.hypot(player.x, player.y));
    const [dx, dy] = throttle > 0.05 ? heading(player) : [0, 0];
    for (const cell of player.cells) {
        const speed = speedOf(cell.mass) * throttle;
        let mx = dx * speed + cell.vx;
        let my = dy * speed + cell.vy;
        // Siblings drift back together, so a split creature stays one crowd
        if (player.cells.length > 1) {
            mx += (cx - cell.x) * 0.5;
            my += (cy - cell.y) * 0.5;
        }
        const margin = radiusOf(cell.mass) / 2;
        cell.x = clamp(cell.x + mx * TICK_SECONDS, margin, size - margin);
        cell.y = clamp(cell.y + my * TICK_SECONDS, margin, size - margin);
        cell.vx *= 0.82;
        cell.vy *= 0.82;
        if (cell.mass > 40) cell.mass -= cell.mass * 0.002 * TICK_SECONDS;
    }
}

/** Siblings join once their time has passed, and hold apart until then. */
function gather(arena: Arena, player: Swimmer): void {
    const cells = player.cells;
    for (let i = 0; i < cells.length; i++)
        for (let j = i + 1; j < cells.length; j++) {
            const a = cells[i]!;
            const b = cells[j]!;
            const gap = Math.hypot(b.x - a.x, b.y - a.y);
            if (arena.tick >= a.mergeAt && arena.tick >= b.mergeAt) {
                if (gap < Math.max(radiusOf(a.mass), radiusOf(b.mass))) {
                    // The earlier one keeps both, moved to the heavier's place
                    if (b.mass > a.mass) {
                        a.x = b.x;
                        a.y = b.y;
                    }
                    a.mass = Math.min(MAX_MASS, a.mass + b.mass);
                    cells.splice(j--, 1);
                }
                continue;
            }
            // Fresh from a split they pass through each other until the shove dies
            const overlap = radiusOf(a.mass) + radiusOf(b.mass) - gap;
            if (overlap <= 0 || Math.hypot(a.vx - b.vx, a.vy - b.vy) > 90) continue;
            const ux = gap > 0.01 ? (b.x - a.x) / gap : 1;
            const uy = gap > 0.01 ? (b.y - a.y) / gap : 0;
            a.x -= (ux * overlap) / 2;
            a.y -= (uy * overlap) / 2;
            b.x += (ux * overlap) / 2;
            b.y += (uy * overlap) / 2;
        }
}

/** Whether `eater` swallows `prey`: enough heavier, and over most of it. */
export function swallows(
    eater: { x: number; y: number; mass: number },
    prey: { x: number; y: number; mass: number }
): boolean {
    if (eater.mass < prey.mass * EAT_RATIO) return false;
    const reach = radiusOf(eater.mass) - radiusOf(prey.mass) * 0.4;
    return (eater.x - prey.x) ** 2 + (eater.y - prey.y) ** 2 < reach * reach;
}

function feed(arena: Arena): void {
    arena.cellGrid.clear();
    const cells: Cell[] = [];
    for (const player of arena.players.values())
        for (const cell of player.cells) {
            arena.cellGrid.add(cell);
            cells.push(cell);
        }
    // Biggest first: what is eaten this step eats nothing in it
    cells.sort((a, b) => b.mass - a.mass || a.id - b.id);
    const eaten = new Set<number>();
    for (const cell of cells) {
        if (eaten.has(cell.id)) continue;
        const radius = radiusOf(cell.mass);
        const owner = arena.players.get(cell.owner)!;
        const meals: Food[] = [];
        arena.foodGrid.near(cell.x, cell.y, radius, (food) => {
            if (food.blob && cell.mass < food.mass * EAT_RATIO) return;
            if ((food.x - cell.x) ** 2 + (food.y - cell.y) ** 2 < radius * radius) meals.push(food);
        });
        for (const food of meals) {
            cell.mass = Math.min(MAX_MASS, cell.mass + food.mass);
            removeFood(arena, food);
        }
        arena.cellGrid.near(cell.x, cell.y, radius, (prey) => {
            if (prey.owner === cell.owner || eaten.has(prey.id) || !swallows(cell, prey)) return;
            const victim = arena.players.get(prey.owner)!;
            if (owner.team >= 0 && victim.team === owner.team) return;
            if (victim.safeUntil > arena.tick) return;
            eaten.add(prey.id);
            cell.mass = Math.min(MAX_MASS, cell.mass + prey.mass);
        });
    }
    if (!eaten.size) return;
    for (const player of arena.players.values()) {
        if (!player.cells.some((cell) => eaten.has(cell.id))) continue;
        player.cells = player.cells.filter((cell) => !eaten.has(cell.id));
        if (!player.cells.length) player.backAt = arena.tick + RESPAWN_TICKS;
    }
}

function hazards(arena: Arena): void {
    const spent = new Set<Hazard>();
    for (const each of arena.hazards) {
        each.x = clamp(each.x + each.vx * TICK_SECONDS, 40, arena.size - 40);
        each.y = clamp(each.y + each.vy * TICK_SECONDS, 40, arena.size - 40);
        each.vx *= 0.9;
        each.vy *= 0.9;
        if (each.kind === "urchin") {
            // A blob spat at an urchin shoves it: a way to send it at somebody
            for (const food of arena.moving)
                if (Math.hypot(food.x - each.x, food.y - each.y) < URCHIN_RADIUS) {
                    each.vx += food.vx * 0.6;
                    each.vy += food.vy * 0.6;
                    removeFood(arena, food);
                }
        }
        // A cell is found by its center, which is all either hazard asks about
        const reach = each.kind === "urchin" ? radiusOf(MAX_MASS) : WHIRLPOOL_RADIUS;
        const touched: Cell[] = [];
        arena.cellGrid.near(each.x, each.y, reach, (cell) => touched.push(cell));
        for (const cell of touched) {
            const player = arena.players.get(cell.owner);
            if (!player?.cells.includes(cell)) continue;
            const gap = Math.hypot(cell.x - each.x, cell.y - each.y);
            if (each.kind === "whirlpool") {
                if (gap < WHIRLPOOL_RADIUS && cell.mass > START_MASS)
                    cell.mass = Math.max(START_MASS, cell.mass * (1 - 0.05 * TICK_SECONDS));
            } else if (
                cell.mass >= URCHIN_MASS &&
                gap < radiusOf(cell.mass) - URCHIN_RADIUS * 0.4
            ) {
                spent.add(each);
                burst(arena, player, cell);
                break;
            }
        }
    }
    if (spent.size)
        arena.hazards = arena.hazards.map((each) =>
            spent.has(each) ? hazard(arena, "urchin") : each
        );
}

export interface Standing {
    readonly id: number;
    readonly name: string;
    readonly mass: number;
    readonly team: number;
}

export function standings(arena: Arena): Standing[] {
    const all: Standing[] = [...arena.players.values()].map((player) => ({
        id: player.id,
        name: player.name,
        team: player.team,
        mass: Math.round(massOf(player))
    }));
    return all.sort((a, b) => b.mass - a.mass || a.id - b.id);
}

/** The heaviest swimmer's name, or `#<team>` in a team game. */
function winnerOf(arena: Arena): string {
    if (!arena.options.teams) return standings(arena)[0]?.name ?? "";
    const totals = Array.from({ length: TEAMS }, () => 0);
    for (const player of arena.players.values()) totals[player.team]! += massOf(player);
    return `#${totals.indexOf(Math.max(...totals))}`;
}

function restart(arena: Arena): void {
    arena.restUntil = 0;
    arena.winner = null;
    arena.endsAt = arena.tick + arena.options.minutes * 60 * TICK_RATE;
    for (const food of [...arena.food.values()]) if (food.blob) removeFood(arena, food);
    for (const player of arena.players.values()) player.cells = [];
    for (const player of arena.players.values()) spawn(arena, player);
}

/** One step of the pool. */
export function step(arena: Arena): void {
    arena.tick++;
    if (arena.restUntil) {
        if (arena.tick >= arena.restUntil) restart(arena);
        return;
    }
    if (arena.endsAt && arena.tick >= arena.endsAt) {
        arena.winner = winnerOf(arena);
        arena.restUntil = arena.tick + REST_TICKS;
        arena.rounds++;
        return;
    }
    think(arena);
    for (const player of arena.players.values()) {
        if (!player.cells.length) {
            if (arena.tick >= player.backAt) spawn(arena, player);
            continue;
        }
        if (player.split) split(arena, player);
        if (player.eject) eject(arena, player);
        player.split = false;
        player.eject = false;
        move(arena, player);
        gather(arena, player);
    }
    for (const food of arena.moving) {
        food.x = clamp(food.x + food.vx * TICK_SECONDS, 0, arena.size);
        food.y = clamp(food.y + food.vy * TICK_SECONDS, 0, arena.size);
        food.vx *= 0.82;
        food.vy *= 0.82;
        if (Math.hypot(food.vx, food.vy) < 20) {
            food.vx = food.vy = 0;
            arena.moving.delete(food);
            arena.foodGrid.add(food);
        }
    }
    feed(arena);
    hazards(arena);
    sprinkle(arena, 8);
}
