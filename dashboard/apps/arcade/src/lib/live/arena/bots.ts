/** The computer's creatures: run from what can eat them, chase what they can
 *  eat, else graze. Each decides a few times a second, not all at once. */

import { between, next } from "../rng";
import { TICK_RATE } from "../types";
import {
    EAT_RATIO,
    SPLIT_MASS,
    URCHIN_MASS,
    radiusOf,
    type Arena,
    type Cell,
    type Food,
    type Swimmer
} from "./sim";

const EVERY = 4;
const SIGHT = 420;
/** How far off the computer notices something to eat, short of what it would run from. */
const HUNT_SIGHT = 260;
/** The longest it chases one creature, and how long it grazes after giving up. */
const CHASE_TICKS = 4 * TICK_RATE;
const REST_TICKS = 5 * TICK_RATE;

function head(player: Swimmer, x: number, y: number): void {
    const length = Math.hypot(x, y) || 1;
    player.x = x / length;
    player.y = y / length;
}

function decide(arena: Arena, player: Swimmer): void {
    const me = player.cells.reduce((a, b) => (b.mass > a.mass ? b : a));
    const seen: { threat: Cell | null; prey: Cell | null; danger: number; near: number } = {
        threat: null,
        prey: null,
        danger: 220,
        near: Infinity
    };
    arena.cellGrid.near(me.x, me.y, SIGHT, (cell) => {
        if (cell.owner === player.id) return;
        const other = arena.players.get(cell.owner);
        if (!other || (player.team >= 0 && other.team === player.team)) return;
        const hunting = me.mass >= cell.mass * EAT_RATIO;
        // One that just came in cannot be eaten, so it is not worth a chase
        if (hunting && other.safeUntil > arena.tick) return;
        const gap = Math.hypot(cell.x - me.x, cell.y - me.y) - radiusOf(cell.mass);
        if (cell.mass >= me.mass * EAT_RATIO && gap < seen.danger) {
            seen.danger = gap;
            seen.threat = cell;
        } else if (hunting && gap < HUNT_SIGHT && gap < seen.near) {
            seen.near = gap;
            seen.prey = cell;
        }
    });
    const { threat } = seen;
    const prey = pursue(arena, player, seen.prey);
    if (threat) {
        const x = me.x - threat.x;
        const y = me.y - threat.y;
        const length = Math.hypot(x, y) || 1;
        // Against a wall, slide along it instead of pushing into it
        const edge = (at: number) => (at < 120 ? 1 : at > arena.size - 120 ? -1 : 0);
        return head(player, x / length + edge(me.x), y / length + edge(me.y));
    }
    if (me.mass >= URCHIN_MASS)
        for (const hazard of arena.hazards)
            if (
                hazard.kind === "urchin" &&
                Math.hypot(hazard.x - me.x, hazard.y - me.y) < radiusOf(me.mass) + 90
            )
                return head(player, me.x - hazard.x, me.y - hazard.y);
    if (prey) {
        head(player, prey.x - me.x, prey.y - me.y);
        // Now and then, a lunge at something small and close
        if (
            player.cells.length === 1 &&
            me.mass >= SPLIT_MASS &&
            me.mass > prey.mass * 2.8 &&
            seen.near < 180
        )
            player.split = next(arena.random) < 0.12;
        return;
    }
    const goal: { food: Food | null; gap: number } = { food: null, gap: Infinity };
    arena.foodGrid.near(me.x, me.y, 200, (food) => {
        const gap = (food.x - me.x) ** 2 + (food.y - me.y) ** 2;
        if (gap < goal.gap) {
            goal.gap = gap;
            goal.food = food;
        }
    });
    if (goal.food) return head(player, goal.food.x - me.x, goal.food.y - me.y);
    head(
        player,
        between(arena.random, 0, arena.size) - me.x,
        between(arena.random, 0, arena.size) - me.y
    );
}

/** Whether to go after `prey`: not while resting, and not one creature for ever - after a while it gives
 *  up and grazes, so nobody is hunted across the whole pool by everything bigger. */
function pursue(arena: Arena, player: Swimmer, prey: Cell | null): Cell | null {
    const chase = (player.chase ??= { prey: -1, until: 0, restUntil: 0 });
    if (!prey || arena.tick < chase.restUntil) return null;
    if (chase.prey !== prey.owner) {
        chase.prey = prey.owner;
        // Some give up sooner than others
        chase.until = arena.tick + Math.round(CHASE_TICKS * between(arena.random, 0.5, 1));
    } else if (arena.tick >= chase.until) {
        chase.prey = -1;
        chase.restUntil = arena.tick + REST_TICKS;
        return null;
    }
    return prey;
}

export function think(arena: Arena): void {
    for (const player of arena.players.values())
        if (player.bot && player.cells.length && (arena.tick + player.id) % EVERY === 0)
            decide(arena, player);
}
