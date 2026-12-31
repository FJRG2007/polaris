"use client";

/** Which of a game's colors each seat of the match on screen wears. A drawing
 *  outside a match, such as a cover or a lesson, keeps the standard order. */

import { createContext, useContext } from "react";

export const Tones = createContext<readonly number[]>([]);

/** The place in the game's colors that a seat is drawn with. */
export function useTone(): (seat: number) => number {
    const colors = useContext(Tones);
    return (seat) => colors[seat] ?? seat;
}
