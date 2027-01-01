/** The computer at the pool table: the easiest pot it can see, aimed as well
 *  as its skill allows. A shot is tried on a copy of the table before it is
 *  taken, so it has one that is legal wherever it finds any. */

import * as table from "./table";
import { simulate, type Shot } from "./physics";
import type { HouseRules } from "../rules/options";
import { playShot, targets, type PoolState, type Seat } from "./rules";

export type Skill = "easy" | "normal" | "hard";

/** How far off the aim may be, in thousandths of a degree. */
const WOBBLE: Readonly<Record<Skill, number>> = { easy: 2400, normal: 800, hard: 0 };
/** How many of the best looking pots a skill plays through before choosing. */
const TRIED: Readonly<Record<Skill, number>> = { easy: 1, normal: 4, hard: 10 };

interface Idea {
    readonly shot: Shot;
    readonly target: number;
    readonly score: number;
}

/** Whether a ball could roll straight from `a` to `b` past all but `skip`. */
function clear(
    balls: readonly table.Ball[],
    a: table.Point,
    b: table.Point,
    skip: readonly number[]
): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy || 1;
    return balls.every((ball) => {
        if (skip.includes(ball.n)) return true;
        const t = ((ball.x - a.x) * dx + (ball.y - a.y) * dy) / length;
        const along = Math.max(0, Math.min(1, t));
        const nearest = { x: a.x + dx * along, y: a.y + dy * along };
        return table.distance(ball, nearest) >= 2 * table.RADIUS - 1;
    });
}

/** Every pot the cue ball at `cue` can see, the likeliest first. */
function ideas(state: PoolState, cue: table.Point, wanted: readonly number[]): Idea[] {
    const found: Idea[] = [];
    for (const ball of state.balls) {
        if (!wanted.includes(ball.n)) continue;
        for (const pocket of table.POCKETS) {
            // Aim a little inside the mouth, not at the very corner
            const into = {
                x: Math.max(10, Math.min(table.WIDTH - 10, pocket.x)),
                y: Math.max(4, Math.min(table.HEIGHT - 4, pocket.y))
            };
            const out = table.distance(ball, into) || 1;
            const ux = (into.x - ball.x) / out;
            const uy = (into.y - ball.y) / out;
            const ghost = { x: ball.x - ux * 2 * table.RADIUS, y: ball.y - uy * 2 * table.RADIUS };
            const reach = table.distance(cue, ghost) || 1;
            const cut = ((ghost.x - cue.x) * ux + (ghost.y - cue.y) * uy) / reach;
            if (cut < 0.25) continue;
            if (!clear(state.balls, cue, ghost, [0, ball.n])) continue;
            if (!clear(state.balls, ball, into, [0, ball.n])) continue;
            const power = Math.round(Math.max(14, Math.min(80, 12 + (reach + out / cut) / 45)));
            found.push({
                shot: { angle: table.angleTo(cue, ghost), power, side: 0, follow: 0 },
                target: ball.n,
                score: (cut * cut) / (1 + (reach + out * 1.5) / 900)
            });
        }
    }
    return found.sort((a, b) => b.score - a.score);
}

/** Where to set the cue ball with it in hand: behind the likeliest pots. */
function placings(state: PoolState, wanted: readonly number[]): table.Point[] {
    const places: table.Point[] = [];
    for (const ball of state.balls) {
        if (!wanted.includes(ball.n)) continue;
        for (const pocket of table.POCKETS) {
            const out = table.distance(ball, pocket) || 1;
            for (const back of [180, 320]) {
                const at = {
                    x: Math.round(ball.x - ((pocket.x - ball.x) / out) * back),
                    y: Math.round(ball.y - ((pocket.y - ball.y) / out) * back)
                };
                if (table.isFree(state.balls, at)) places.push(at);
            }
        }
    }
    return places;
}

export function poolShot(
    state: PoolState,
    seat: Seat,
    skill: Skill,
    rules: HouseRules,
    random: () => number = Math.random
): Shot {
    const wobble = (shot: Shot): Shot => {
        const off = Math.round((random() * 2 - 1) * WOBBLE[skill]);
        return { ...shot, angle: (shot.angle + off + table.TURN) % table.TURN };
    };
    if (state.opening) {
        const apex = state.balls.filter((ball) => ball.n !== 0).sort((a, b) => a.x - b.x)[0]!;
        // A little off center, which spreads the rack better
        const at = { x: table.HEAD.x, y: table.HEAD.y + 60 };
        const angle = table.angleTo(at, apex);
        return wobble({ angle, power: 100, side: 0, follow: 0, ...at });
    }
    const other: Seat = seat === 0 ? 1 : 0;
    const wanted = targets(state, seat, rules);
    let found: Idea[] = [];
    if (state.hand) {
        for (const at of placings(state, wanted)) {
            const best = ideas(state, at, wanted)[0];
            if (best) found.push({ ...best, shot: { ...best.shot, ...at } });
        }
        found.sort((a, b) => b.score - a.score);
    } else found = ideas(state, state.balls.find((ball) => ball.n === 0)!, wanted);

    let safe: Shot | null = null;
    for (const idea of found.slice(0, TRIED[skill])) {
        const tries =
            skill === "hard"
                ? [
                      idea.shot,
                      { ...idea.shot, follow: -50 },
                      { ...idea.shot, power: Math.min(100, idea.shot.power + 20) }
                  ]
                : [idea.shot];
        for (const shot of tries) {
            const played = playShot(state, seat, shot, rules);
            if (!played || played.state.foul || played.winner === other) continue;
            safe ??= shot;
            if (played.winner === seat || played.state.last!.potted.includes(idea.target))
                return wobble(shot);
        }
    }
    if (safe) return wobble(safe);

    // Nothing to pot: look all round for a touch that breaks no rule
    let touching: Shot | null = null;
    for (const power of [35, 65, 95]) {
        for (let angle = 0; angle < table.TURN; angle += 3000) {
            const shot: Shot = { angle, power, side: 0, follow: 0 };
            const played = playShot(state, seat, shot, rules);
            if (!played || played.winner === other) continue;
            if (!played.state.foul) return wobble(shot);
            const first = simulate(state.balls, shot).first;
            if (first !== null && wanted.includes(first)) touching ??= shot;
        }
    }
    return touching ?? { angle: 0, power: 50, side: 0, follow: 0 };
}
