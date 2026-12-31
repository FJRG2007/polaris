/** The computer's moves. Easy takes a win or blocks one and otherwise plays at
 *  random; hard looks ahead. */

import * as grid from "./rules/grid";
import * as sea from "./rules/sea";
import type { HouseRules } from "./rules/options";

export type Level = "easy" | "hard";

const WIN = 1_000_000;
const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
] as const;
const SIDES = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
] as const;

function pick<T>(items: readonly T[], random: () => number): T {
    return items[Math.floor(random() * items.length)]!;
}

/** Every run of `need` cells, counted by who could still complete it. */
function judge(board: readonly grid.Cell[], shape: grid.GridShape, seat: grid.Seat): number {
    const { width, height, need } = shape;
    let total = 0;
    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            for (const [dx, dy] of DIRECTIONS) {
                const endColumn = column + dx * (need - 1);
                const endRow = row + dy * (need - 1);
                if (endColumn >= width || endRow < 0 || endRow >= height) continue;
                let mine = 0;
                let theirs = 0;
                for (let step = 0; step < need; step++) {
                    const owner = board[(row + dy * step) * width + column + dx * step];
                    if (owner === seat) mine++;
                    else if (owner !== null) theirs++;
                }
                if (!theirs) total += mine * mine;
                if (!mine) total -= theirs * theirs;
            }
        }
    }
    return total;
}

/** What `move` is worth to the one who made it, searching `depth` more. */
function score(
    played: grid.Played,
    shape: grid.GridShape,
    seat: grid.Seat,
    depth: number,
    alpha: number,
    beta: number
): number {
    if (played.winner === "draw") return 0;
    if (played.winner !== null) return played.winner === seat ? WIN + depth : -WIN - depth;
    return -search(played.board, shape, seat === 0 ? 1 : 0, depth, alpha, beta);
}

function search(
    board: readonly grid.Cell[],
    shape: grid.GridShape,
    seat: grid.Seat,
    depth: number,
    alpha: number,
    beta: number
): number {
    if (depth === 0) return judge(board, shape, seat) * (shape.misere ? -1 : 1);
    for (const move of grid.legalMoves(board, shape, seat)) {
        const played = grid.playGrid(board, shape, seat, move)!;
        const value = score(played, shape, seat, depth - 1, -beta, -alpha);
        if (value > alpha) alpha = value;
        if (alpha >= beta) break;
    }
    return alpha;
}

export function gridMove(
    board: readonly grid.Cell[],
    shape: grid.GridShape,
    seat: grid.Seat,
    level: Level,
    random: () => number = Math.random
): number {
    const moves = grid.legalMoves(board, shape, seat);
    const other: grid.Seat = seat === 0 ? 1 : 0;
    const wins = moves.find((move) => grid.playGrid(board, shape, seat, move)!.winner === seat);
    if (wins !== undefined) return wins;
    // Where a line loses there is nothing to block
    const block = shape.misere
        ? undefined
        : moves.find((move) => grid.playGrid(board, shape, other, move)?.winner === other);
    if (block !== undefined) return block;
    if (level === "easy") {
        const safe = moves.filter(
            (move) => grid.playGrid(board, shape, seat, move)!.winner !== other
        );
        return pick(safe.length ? safe : moves, random);
    }
    // The 3x3 board is searched to the end; larger ones to a depth that stays instant
    const cells = shape.width * shape.height;
    const depth = shape.gravity ? (shape.popOut ? 4 : 5) : cells <= 9 ? cells : 4;
    const scored = moves.map((move) => {
        const played = grid.playGrid(board, shape, seat, move)!;
        return { move, value: score(played, shape, seat, depth - 1, -WIN * 2, WIN * 2) };
    });
    const best = Math.max(...scored.map((each) => each.value));
    return pick(
        scored.filter((each) => each.value === best),
        random
    ).move;
}

/** The cells no ship can be on: ships never touch, so a sunk one clears the
 *  cells around it and a hit clears its diagonals. */
function ruledOut(shots: readonly sea.Shot[], sunk: readonly (readonly number[])[]): Set<number> {
    const out = new Set<number>();
    for (const cell of sunk.flat()) for (const near of sea.area(cell, 1)) out.add(near);
    for (const shot of shots) {
        if (!shot.hit) continue;
        for (const near of sea.area(shot.cell, 1))
            if (
                near % sea.SEA_SIZE !== shot.cell % sea.SEA_SIZE &&
                Math.floor(near / sea.SEA_SIZE) !== Math.floor(shot.cell / sea.SEA_SIZE)
            )
                out.add(near);
    }
    return out;
}

/** The hits on ships still afloat. */
function wounds(shots: readonly sea.Shot[], sunk: readonly (readonly number[])[]): number[] {
    const gone = new Set(sunk.flat());
    return shots.filter((shot) => shot.hit && !gone.has(shot.cell)).map((shot) => shot.cell);
}

/** Where to fire next, from what its own shots have shown. `clear` are cells it
 *  otherwise knows to be empty. */
export function seaShot(
    shots: readonly sea.Shot[],
    sunk: readonly (readonly number[])[],
    level: Level,
    random: () => number = Math.random,
    clear: ReadonlySet<number> = new Set(),
    rules: HouseRules = {}
): number {
    const size = sea.SEA_SIZE;
    const fired = new Set(shots.map((shot) => shot.cell));
    const unfired = Array.from({ length: size * size }, (_, cell) => cell).filter(
        (cell) => !fired.has(cell)
    );
    // Easy does not reason from ships being unable to touch
    const empty =
        level === "hard" && !sea.mayTouch(rules) ? ruledOut(shots, sunk) : new Set<number>();
    const likely = unfired.filter((cell) => !empty.has(cell) && !clear.has(cell));
    const open = likely.length ? likely : unfired;
    const wounded = wounds(shots, sunk);
    const step = (cell: number, dx: number, dy: number) => {
        const column = (cell % size) + dx;
        const row = Math.floor(cell / size) + dy;
        if (column < 0 || column >= size || row < 0 || row >= size) return null;
        return row * size + column;
    };
    const near: number[] = [];
    const inLine: number[] = [];
    for (const cell of wounded) {
        for (const [dx, dy] of SIDES) {
            const next = step(cell, dx, dy);
            if (next === null || fired.has(next) || empty.has(next)) continue;
            near.push(next);
            const behind = step(cell, -dx, -dy);
            if (behind !== null && wounded.includes(behind)) inLine.push(next);
        }
    }
    if (level === "hard" && inLine.length) return pick(inLine, random);
    if (near.length) return pick(near, random);
    // Hunting: where the shortest ship covers two cells, every other square finds them all
    const singles = Math.min(...sea.fleetFor(rules)) < 2;
    const checker = singles
        ? []
        : open.filter((c) => ((c % size) + Math.floor(c / size)) % 2 === 0);
    return pick(level === "hard" && checker.length ? checker : open, random);
}

export interface SeaKnowledge {
    readonly shots: readonly sea.Shot[];
    readonly sunk: readonly (readonly number[])[];
    /** Its own sonar scans. */
    readonly pings: readonly { readonly cell: number; readonly found: boolean }[];
    /** The specials it still holds. */
    readonly arsenal: sea.Arsenal;
    readonly rules?: HouseRules;
}

export interface SeaMove {
    readonly cell: number;
    readonly weapon: sea.Weapon;
    readonly horizontal?: boolean;
}

/** How often each level reaches for a special while it hunts. */
const SPECIAL_ODDS = { easy: 0.12, hard: 0.45 } as const;

/** What to do on its turn at sea. A wounded ship is finished with plain shots;
 *  while hunting it spends specials where they cover the most unknown water. */
export function seaMove(
    known: SeaKnowledge,
    level: Level,
    random: () => number = Math.random
): SeaMove {
    const { shots, sunk, pings, arsenal } = known;
    const fired = new Set(shots.map((shot) => shot.cell));
    const clear = new Set(pings.filter((p) => !p.found).flatMap((p) => sea.area(p.cell, 1)));
    const plain = (): SeaMove => ({
        cell: seaShot(shots, sunk, level, random, clear, known.rules),
        weapon: "shot"
    });
    if (wounds(shots, sunk).length) return plain();
    const empty =
        level === "hard" && !sea.mayTouch(known.rules)
            ? ruledOut(shots, sunk)
            : new Set<number>();
    const unknown = (cell: number) => !fired.has(cell) && !empty.has(cell) && !clear.has(cell);
    // A scan that found something, with no hit there since, is followed up first
    const scanned = pings
        .filter((ping) => ping.found)
        .flatMap((ping) => {
            const cells = sea.area(ping.cell, 1);
            const hit = shots.some((shot) => shot.hit && cells.includes(shot.cell));
            return hit ? [] : cells.filter(unknown);
        });
    if (scanned.length) return { cell: pick(scanned, random), weapon: "shot" };
    if (random() >= SPECIAL_ODDS[level]) return plain();
    const all = Array.from({ length: sea.SEA_SIZE * sea.SEA_SIZE }, (_, cell) => cell);
    const choices: SeaMove[] = [];
    /** Hard aims where the most unknown water is; easy anywhere that does something. */
    const add = (weapon: sea.Weapon, horizontal?: boolean) => {
        const worth = all
            .map((cell) => ({
                cell,
                count: sea.reach(weapon, cell, horizontal).filter(unknown).length
            }))
            .filter((each) => each.count > 0);
        if (!worth.length) return;
        const most = Math.max(...worth.map((each) => each.count));
        const aim = pick(
            level === "hard" ? worth.filter((each) => each.count === most) : worth,
            random
        );
        choices.push({
            cell: aim.cell,
            weapon,
            ...(horizontal === undefined ? {} : { horizontal })
        });
    };
    if (arsenal.bomb > 0 && sunk.length >= sea.BOMB_AFTER_SINKS) add("bomb");
    else {
        if (arsenal.cluster > 0) add("cluster");
        if (arsenal.torpedo > 0) add("torpedo", random() < 0.5);
        if (arsenal.sonar > 0) add("sonar");
    }
    return choices.length ? pick(choices, random) : plain();
}
