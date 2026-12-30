/**
 * The Prism Rush deck: four colors, each with a 0, two of 1 to 9 and two of each
 * action, and four of each wild. 108 cards, a card being its index here.
 */

/** Ruby, sun, leaf, wave. Each has its own mark, so color is never the only sign. */
export const COLORS = [0, 1, 2, 3] as const;
export type CardColor = (typeof COLORS)[number];

export const FACES = [
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "skip",
    "reverse",
    "two",
    "wild",
    "four"
] as const;
export type Face = (typeof FACES)[number];

export interface Card {
    /** Null for a wild. */
    readonly color: CardColor | null;
    readonly face: Face;
}

const colored = (color: CardColor): Card[] =>
    FACES.slice(0, 13).flatMap((face) =>
        Array.from({ length: face === "0" ? 1 : 2 }, () => ({ color, face }))
    );

export const DECK: readonly Card[] = [
    ...COLORS.flatMap(colored),
    ...(["wild", "four"] as const).flatMap((face) =>
        Array.from({ length: 4 }, () => ({ color: null, face }))
    )
];

/** What a card left in a hand is worth to whoever went out. */
export function points(card: number): number {
    const { color, face } = DECK[card]!;
    if (color === null) return 50;
    return face.length === 1 ? Number(face) : 20;
}
