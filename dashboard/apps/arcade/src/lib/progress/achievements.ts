/**
 * Every achievement, as data: a condition over the reader's stats in the game or
 * over the events one match emitted (`events.ts`). A hidden one is an easter
 * egg: it is never sent to a reader who has not unlocked it.
 */

import { PARTY_KINDS, type PartyKind } from "../party/schema";

export type StatName = "played" | "wins" | "bestStreak" | "level" | "gamesWon";

export type Condition =
    | { readonly stat: StatName; readonly atLeast: number }
    /** Events of one match; `win` asks for that match to have been won too. */
    | { readonly event: string; readonly atLeast?: number; readonly win?: boolean };

export type AchievementIcon =
    "trophy" | "medal" | "star" | "flame" | "bot" | "zap" | "crown" | "target" | "ghost" | "gem";

export interface Achievement {
    readonly id: string;
    /** Null for the ones won across every game. */
    readonly game: PartyKind | null;
    /** The key under `progress.achievements` naming it. */
    readonly words: string;
    readonly condition: Condition;
    readonly hidden: boolean;
    readonly icon: AchievementIcon;
}

type Seed = Pick<Achievement, "words" | "condition" | "icon"> & { readonly hidden?: boolean };

const COMMON: readonly Seed[] = [
    { words: "firstWin", condition: { stat: "wins", atLeast: 1 }, icon: "trophy" },
    { words: "tenWins", condition: { stat: "wins", atLeast: 10 }, icon: "medal" },
    { words: "regular", condition: { stat: "played", atLeast: 25 }, icon: "star" },
    { words: "streak", condition: { stat: "bestStreak", atLeast: 3 }, icon: "flame" }
];

/** Every game but the ones that ask questions has a computer to beat. */
const MACHINE: Seed = { words: "beatHard", condition: { event: "beat-hard" }, icon: "bot" };

const egg = (words: string, condition: Condition, icon: AchievementIcon): Seed => ({
    words,
    condition,
    icon,
    hidden: true
});

const LINES: readonly Seed[] = [
    egg("diagonal", { event: "diagonal", win: true }, "target"),
    egg("quick", { event: "lightning", win: true }, "zap")
];

const OWN: Record<PartyKind, readonly Seed[]> = {
    // The newest games carry the common ones only
    trivia: [],
    shed: [],
    brisca: [egg("richTrick", { event: "rich-trick" }, "gem")],
    chinchon: [
        egg("cleanClose", { event: "clean-close" }, "target"),
        egg("sevenRun", { event: "chinchon", win: true }, "crown")
    ],
    memory: [],
    mines: [],
    word: [egg("sharp", { event: "sharp" }, "gem")],
    reaction: [egg("flash", { event: "flash" }, "zap")],
    draw: [
        egg("sharpEye", { event: "first-guess", atLeast: 3 }, "target"),
        egg("crystalClear", { event: "all-guessed" }, "gem")
    ],
    bingo: [
        egg("swift", { event: "swift-house", win: true }, "zap"),
        egg("sweep", { event: "all-prizes", win: true }, "crown")
    ],
    dominoes: [egg("locksmith", { event: "locked-win", win: true }, "target")],
    pool: [egg("opener", { event: "break-pot", win: true }, "zap")],
    quiz: [
        egg("flawless", { event: "perfect" }, "gem"),
        egg("fullHouse", { event: "crowd", win: true }, "crown")
    ],
    three: LINES,
    four: LINES,
    sea: [
        egg("untouched", { event: "untouched", win: true }, "ghost"),
        egg("bombFinish", { event: "bomb-finish", win: true }, "zap"),
        egg("echo", { event: "sonar-find", atLeast: 2 }, "target")
    ],
    gomoku: LINES,
    reversi: [
        egg("corners", { event: "corners", win: true }, "crown"),
        egg("wipeout", { event: "wipeout", win: true }, "ghost")
    ],
    checkers: [
        egg("leaper", { event: "jump-on", atLeast: 2 }, "zap"),
        egg("royalty", { event: "kings", win: true }, "crown")
    ],
    dots: [
        egg("chain", { event: "box-chain" }, "gem"),
        egg("shutout", { event: "shutout", win: true }, "ghost")
    ],
    mancala: [
        egg("harvest", { event: "big-capture" }, "gem"),
        egg("landslide", { event: "landslide", win: true }, "crown")
    ],
    chess: [
        egg("scholar", { event: "quick-mate", win: true }, "zap"),
        egg("castleMate", { event: "castle-mate", win: true }, "crown"),
        egg("underpromotion", { event: "underpromotion", win: true }, "gem")
    ],
    parchis: [
        egg("hunter", { event: "capture", atLeast: 3 }, "target"),
        egg("unscathed", { event: "unscathed", win: true }, "ghost")
    ],
    goose: [
        egg("phoenix", { event: "death", win: true }, "flame"),
        egg("flock", { event: "goose", atLeast: 3 }, "gem")
    ]
};

const OVERALL: readonly Seed[] = [
    { words: "allRounder", condition: { stat: "gamesWon", atLeast: 5 }, icon: "star" },
    { words: "veteran", condition: { stat: "level", atLeast: 10 }, icon: "crown" }
];

const declare = (game: PartyKind | null, seed: Seed): Achievement => ({
    ...seed,
    id: `${game ?? "all"}.${seed.words}`,
    game,
    hidden: seed.hidden ?? false
});

export const ACHIEVEMENTS: readonly Achievement[] = [
    ...PARTY_KINDS.flatMap((game) =>
        [
            ...COMMON,
            ...(game === "quiz" || game === "trivia" || game === "draw" ? [] : [MACHINE]),
            ...OWN[game]
        ].map((seed) => declare(game, seed))
    ),
    ...OVERALL.map((seed) => declare(null, seed))
];

export interface Facts {
    readonly stats: Record<StatName, number>;
    readonly events: Readonly<Record<string, number>>;
    readonly won: boolean;
}

export function met(condition: Condition, facts: Facts): boolean {
    if ("stat" in condition) return facts.stats[condition.stat] >= condition.atLeast;
    if (condition.win && !facts.won) return false;
    return (facts.events[condition.event] ?? 0) >= (condition.atLeast ?? 1);
}
