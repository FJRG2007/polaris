/**
 * The level path of Twin cards played alone: what each level asks for and how
 * many stars a clear is worth. Pure, so the server that settles a level and the
 * screen that draws it read the same numbers.
 */

export const LEVEL_COUNT = 30;
/** Stars per level number; a level never cleared is absent. */
export type LevelStars = Readonly<Record<number, number>>;

export interface LevelRules {
    readonly level: number;
    readonly cols: number;
    readonly rows: number;
    /** Turns of two cards allowed, or null where they are not counted. */
    readonly moveLimit: number | null;
    /** From the first card turned over. */
    readonly timeLimitMs: number | null;
    /** The cards still down move after this many pairs found, or null. */
    readonly shuffleEvery: number | null;
    /** Looks at one card. */
    readonly peeks: number;
    /** At most this many moves and this much time for two and three stars. */
    readonly two: { readonly moves: number; readonly ms: number };
    readonly three: { readonly moves: number; readonly ms: number };
}

type Table = readonly [cols: number, rows: number];

interface Stage {
    /** One level per table, in order. */
    readonly tables: readonly Table[];
    /** Moves allowed per pair, at the first and last level of the stage. */
    readonly moves?: readonly [number, number];
    readonly secondsPerPair?: readonly [number, number];
    readonly shuffleEvery?: number;
    readonly peeks?: number;
}

/** More pairs first, then a move limit, then the clock, then moving cards. */
const STAGES: readonly Stage[] = [
    {
        tables: [
            [3, 2],
            [4, 2],
            [4, 3],
            [4, 3],
            [4, 4],
            [4, 4],
            [5, 4],
            [6, 4]
        ]
    },
    {
        tables: [
            [4, 3],
            [4, 4],
            [4, 4],
            [5, 4],
            [5, 4],
            [6, 4],
            [6, 4],
            [6, 5]
        ],
        moves: [3.2, 2.5]
    },
    {
        tables: [
            [4, 4],
            [4, 4],
            [5, 4],
            [5, 4],
            [6, 4],
            [6, 4],
            [6, 5],
            [6, 6]
        ],
        moves: [3, 2.4],
        secondsPerPair: [12, 9]
    },
    {
        tables: [
            [4, 4],
            [5, 4],
            [6, 4],
            [6, 5],
            [6, 6],
            [6, 6]
        ],
        moves: [3.6, 3],
        secondsPerPair: [13, 10],
        shuffleEvery: 4,
        peeks: 1
    }
];

const between = ([from, to]: readonly [number, number], at: number, of: number) =>
    from + ((to - from) * at) / Math.max(1, of - 1);

/** The rules of `level`, from 1 to `LEVEL_COUNT`; null for any other number. */
export function levelRules(level: number): LevelRules | null {
    if (!Number.isInteger(level) || level < 1 || level > LEVEL_COUNT) return null;
    let at = level - 1;
    const stage = STAGES.find((each) => {
        if (at < each.tables.length) return true;
        at -= each.tables.length;
        return false;
    })!;
    const [cols, rows] = stage.tables[at]!;
    const pairs = (cols * rows) / 2;
    const of = stage.tables.length;
    // Moving cards cost what was remembered, so the stars ask for less
    const slack = stage.shuffleEvery ? 1.25 : 1;
    const star = (moves: number, seconds: number) => ({
        moves: Math.ceil(pairs * moves * slack),
        ms: Math.ceil(pairs * seconds * slack) * 1000
    });
    return {
        level,
        cols,
        rows,
        moveLimit: stage.moves ? Math.ceil(pairs * between(stage.moves, at, of)) : null,
        timeLimitMs: stage.secondsPerPair
            ? Math.ceil(pairs * between(stage.secondsPerPair, at, of)) * 1000
            : null,
        shuffleEvery: stage.shuffleEvery ?? null,
        peeks: stage.peeks ?? 0,
        two: star(2.2, 8),
        three: star(1.7, 5)
    };
}

/** 0 where a limit was passed; otherwise 1 to 3, both moves and time counting. */
export function levelStars(rules: LevelRules, moves: number, elapsedMs: number): number {
    if (rules.moveLimit !== null && moves > rules.moveLimit) return 0;
    if (rules.timeLimitMs !== null && elapsedMs > rules.timeLimitMs) return 0;
    const within = (goal: LevelRules["two"]) => moves <= goal.moves && elapsedMs <= goal.ms;
    return within(rules.three) ? 3 : within(rules.two) ? 2 : 1;
}

/** The first level is always open; each other opens by clearing the one before. */
export const levelOpen = (stars: LevelStars, level: number): boolean =>
    level === 1 || (stars[level - 1] ?? 0) > 0 || (stars[level] ?? 0) > 0;
