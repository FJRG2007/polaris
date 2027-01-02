/** Eight-ball, and nine-ball as a house rule: the rack, who owns which balls,
 *  the fouls and how a frame is won. */

import * as table from "./table";
import { choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";
import { simulate, STEPS_PER_SECOND, type Outcome, type Shot } from "./physics";

export const POOL_OPTIONS: RuleOptions = {
    game: choice("eight", "nine"),
    guide: choice("long", "short", "off"),
    skill: choice("normal", "easy", "hard"),
    /** Two against two: a side shares its balls, its players take turns. */
    teams: toggle(false)
};

export type Group = "solids" | "stripes";
export type Foul = "scratch" | "miss" | "wrong" | "rail";
export type Seat = 0 | 1;

export interface PoolState {
    readonly balls: readonly table.Ball[];
    readonly groups: readonly [Group | null, Group | null];
    /** The one to shoot may set the cue ball down first. */
    readonly hand: boolean;
    /** The rack has not been broken: the cue ball stays behind the head line. */
    readonly opening: boolean;
    readonly shots: number;
    /** What was wrong with the last shot. */
    readonly foul: Foul | null;
    /** The seats of the side that won. */
    readonly winners?: readonly number[];
    /** Who potted a ball off the break. */
    readonly broke: Seat | null;
    /** The last shot and the table it was played on, to watch it again. */
    readonly last: {
        readonly seq: number;
        readonly from: readonly table.Ball[];
        readonly shot: Shot;
        readonly potted: readonly number[];
        readonly ms: number;
    } | null;
}

export const groupOf = (n: number): Group | null =>
    n >= 1 && n <= 7 ? "solids" : n >= 9 && n <= 15 ? "stripes" : null;

const otherGroup = (group: Group): Group => (group === "solids" ? "stripes" : "solids");

/** Rows of the rack from its front ball. */
const TRIANGLE = [1, 2, 3, 4, 5];
const DIAMOND = [1, 2, 3, 2, 1];

function spots(rows: readonly number[]): table.Point[] {
    const gap = 2 * table.RADIUS + 0.5;
    return rows.flatMap((count, row) =>
        Array.from({ length: count }, (_, at) => ({
            x: table.FOOT.x + row * gap * 0.866,
            y: table.FOOT.y + (at - (count - 1) / 2) * gap
        }))
    );
}

function shuffled(list: number[], random: () => number): number[] {
    for (let at = list.length - 1; at > 0; at -= 1) {
        const swap = Math.floor(random() * (at + 1));
        [list[at], list[swap]] = [list[swap]!, list[at]!];
    }
    return list;
}

/** The numbers of a fresh rack, in the order of its spots. */
function rack(nine: boolean, random: () => number): number[] {
    if (nine) {
        // The one in front, the nine in the middle
        const rest = shuffled([2, 3, 4, 5, 6, 7, 8], random);
        return [1, rest[0]!, rest[1]!, rest[2]!, 9, rest[3]!, rest[4]!, rest[5]!, rest[6]!];
    }
    const solids = shuffled([1, 2, 3, 4, 5, 6, 7], random);
    const stripes = shuffled([9, 10, 11, 12, 13, 14, 15], random);
    // A solid in one back corner and a stripe in the other, the eight inside
    const back = [solids.pop()!, stripes.pop()!];
    const rest = shuffled([...solids, ...stripes], random);
    const order: number[] = [];
    for (let at = 0; at < 15; at += 1)
        order.push(at === 4 ? 8 : at === 10 ? back[0]! : at === 14 ? back[1]! : rest.pop()!);
    return order;
}

export function startPool(rules: HouseRules, random: () => number = Math.random): PoolState {
    const nine = rules.game === "nine";
    const places = spots(nine ? DIAMOND : TRIANGLE);
    return {
        balls: [
            { n: 0, ...table.HEAD },
            ...rack(nine, random).map((n, at) => ({ n, ...places[at]! }))
        ],
        groups: [null, null],
        hand: true,
        opening: true,
        shots: 0,
        foul: null,
        broke: null,
        last: null
    };
}

/** The balls `seat` may hit first. */
export function targets(state: PoolState, seat: Seat, rules: HouseRules): number[] {
    const on = state.balls.map((ball) => ball.n).filter((n) => n !== 0);
    if (rules.game === "nine") return on.length ? [Math.min(...on)] : [];
    const group = state.groups[seat];
    if (!group) return on.filter((n) => n !== 8);
    const own = on.filter((n) => groupOf(n) === group);
    return own.length ? own : on.filter((n) => n === 8);
}

/** The nearest free place to `wanted`, looking along the table. */
function place(balls: readonly table.Ball[], wanted: table.Point): table.Point {
    for (let away = 0; away < table.WIDTH; away += table.RADIUS / 2)
        for (const x of [wanted.x + away, wanted.x - away])
            if (table.isFree(balls, { x, y: wanted.y })) return { x, y: wanted.y };
    return wanted;
}

const whole = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;

/** Whether a shot is one the table allows as it lies. */
export function legalShot(state: PoolState, shot: Shot): boolean {
    if (!whole(shot.angle, 0, table.TURN - 1) || !whole(shot.power, 1, 100)) return false;
    if (!whole(shot.side, -100, 100) || !whole(shot.follow, -100, 100)) return false;
    if (shot.side * shot.side + shot.follow * shot.follow > 100 * 100) return false;
    if (shot.x === undefined && shot.y === undefined) return true;
    if (shot.x === undefined || shot.y === undefined || !state.hand) return false;
    if (state.opening && shot.x > table.HEAD.x) return false;
    return table.isFree(state.balls, { x: shot.x, y: shot.y });
}

export interface Played {
    readonly state: PoolState;
    /** The side that shoots next. */
    readonly turn: Seat;
    readonly winner: Seat | null;
}

function foulOf(state: PoolState, seat: Seat, rules: HouseRules, outcome: Outcome): Foul | null {
    if (outcome.potted.some((ball) => ball.n === 0)) return "scratch";
    if (outcome.first === null) return "miss";
    if (!targets(state, seat, rules).includes(outcome.first)) return "wrong";
    if (!outcome.potted.length && !outcome.railAfter) return "rail";
    return null;
}

/** Who shoots after `shooter`: the same player while their side keeps the
 *  table, else the next seat. Seats alternate sides, so with four the two
 *  teammates take their side's visits in turn. */
export const nextShooter = (shooter: number, kept: boolean, seats: number): number =>
    kept ? shooter : (shooter + 1) % seats;

/** The frame after side `seat` plays `shot`, or null where it may not be played. */
export function playShot(
    state: PoolState,
    seat: Seat,
    shot: Shot,
    rules: HouseRules
): Played | null {
    if (!legalShot(state, shot)) return null;
    // Only the shot's own fields: whatever else came along is not kept
    const { angle, power, side, follow, x, y } = shot;
    const kept: Shot = {
        angle,
        power,
        side,
        follow,
        ...(x === undefined ? {} : { x, y })
    };
    const outcome = simulate(state.balls, kept);
    const nine = rules.game === "nine";
    const foul = foulOf(state, seat, rules, outcome);
    const other: Seat = seat === 0 ? 1 : 0;
    const potted = outcome.potted.map((ball) => ball.n);
    const objects = potted.filter((n) => n !== 0);
    let balls = [...outcome.balls];
    const spot = (n: number, at: table.Point) => balls.push({ n, ...place(balls, at) });

    let winner: Seat | null = null;
    let groups = state.groups;
    let again = foul === null && objects.length > 0;
    if (nine) {
        if (potted.includes(9)) {
            if (foul) spot(9, table.FOOT);
            else winner = seat;
        }
    } else if (potted.includes(8)) {
        if (state.opening) spot(8, table.FOOT);
        else {
            // The eight wins only once the shooter's own balls were gone before
            const clear = targets(state, seat, rules).includes(8);
            winner = clear && !foul ? seat : other;
        }
    }
    if (!nine && winner === null && !state.opening && !foul) {
        const claimed = groups[seat] ?? objects.map(groupOf).find((group) => group !== null);
        if (claimed) {
            groups = seat === 0 ? [claimed, otherGroup(claimed)] : [otherGroup(claimed), claimed];
            again = objects.some((n) => groupOf(n) === claimed);
        }
    }
    if (foul === "scratch") balls = [{ n: 0, ...place(balls, table.HEAD) }, ...balls];

    const shots = state.shots + 1;
    const last = {
        seq: shots,
        from: state.balls,
        shot: kept,
        potted,
        ms: Math.round((outcome.steps / STEPS_PER_SECOND) * 1000)
    };
    // Practice alone: nobody wins, the same player goes on and a cleared table
    // is racked again
    if (rules.practice) {
        const cleared = balls.every((ball) => ball.n === 0);
        const scratch = foul === "scratch";
        return {
            state: {
                ...state,
                ...(cleared ? startPool(rules) : { balls, hand: scratch, opening: false }),
                foul: scratch ? foul : null,
                shots,
                last
            },
            turn: seat,
            winner: null
        };
    }
    return {
        state: {
            balls,
            groups,
            hand: foul !== null,
            opening: false,
            shots,
            foul,
            broke: state.opening && !foul && objects.length ? seat : state.broke,
            last
        },
        turn: winner !== null || again ? seat : other,
        winner
    };
}
