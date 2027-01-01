/**
 * Who plays which color, for every game that tells its seats apart by one. A
 * game's colors are data: add a name here and its hex where the screens keep
 * the game's colors, in the same order. Two-sided games read it as the side.
 */

import type { PartyKind } from "./schema";

/** A chosen color, by its place in the game's list, or one drawn at each round. */
export type ColorWish = number | "random";

const PAWNS = ["yellow", "blue", "red", "green"] as const;
/** Parchis grows to six and eight arm boards, each arm a color of its own. */
const PARCHIS = [...PAWNS, "violet", "orange", "teal", "pink"] as const;
const PUZZLE = ["blue", "orange", "green", "pink"] as const;

/** Each game's colors by name; a game left out has none to choose. */
export const COLOR_NAMES: Partial<Record<PartyKind, readonly string[]>> = {
    chess: ["white", "black"],
    three: ["pink", "teal"],
    four: ["red", "yellow"],
    sea: ["blue", "orange"],
    gomoku: ["violet", "white"],
    reversi: ["yellow", "white"],
    checkers: ["red", "white"],
    dots: ["blue", "orange"],
    mancala: ["teal", "pink"],
    parchis: PARCHIS,
    goose: PAWNS,
    memory: PUZZLE,
    brisca: ["coral", "blue", "green", "yellow"],
    chinchon: ["coral", "blue", "green", "yellow", "violet", "pink"],
    pool: ["yellow", "blue", "coral", "violet"],
    mines: PUZZLE,
    word: PUZZLE,
    reaction: PUZZLE,
    dominoes: PUZZLE,
    shed: [
        "coral",
        "yellow",
        "green",
        "blue",
        "violet",
        "pink",
        "teal",
        "orange",
        "lime",
        "gray"
    ]
};

export const colorCount = (kind: PartyKind): number => COLOR_NAMES[kind]?.length ?? 0;

/**
 * The color of each seat. A chosen color goes to whoever holds it first; a
 * seat that asked for a random one, or asked for nothing while `draw` is on,
 * gets one of those left; any other keeps its standard color while it is free.
 */
export function assignColors({
    wishes,
    standard,
    count,
    draw,
    opposite = false,
    random = Math.random
}: {
    wishes: readonly (ColorWish | undefined)[];
    standard: readonly number[];
    count: number;
    draw: boolean;
    /** Two players on four arms: a drawn color sits across from the other. */
    opposite?: boolean;
    random?: () => number;
}): number[] {
    const taken = new Set<number>();
    const colors: (number | null)[] = wishes.map((wish) => {
        if (typeof wish !== "number" || wish < 0 || wish >= count || taken.has(wish)) return null;
        taken.add(wish);
        return wish;
    });
    wishes.forEach((wish, seat) => {
        if (colors[seat] !== null) return;
        const free = Array.from({ length: count }, (_, color) => color).filter(
            (color) => !taken.has(color)
        );
        let color = standard[seat] ?? seat;
        if (wish === "random" || (wish === undefined && draw)) {
            const other = colors[seat === 0 ? 1 : 0];
            const across =
                opposite && wishes.length === 2 && typeof other === "number"
                    ? (other + 2) % count
                    : null;
            color =
                across !== null && free.includes(across)
                    ? across
                    : free[Math.floor(random() * free.length)]!;
        } else if (!free.includes(color)) color = free[0]!;
        colors[seat] = color;
        taken.add(color);
    });
    return colors as number[];
}
