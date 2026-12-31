/** The one XP and level curve every game shares. */

/** XP at which `level` begins: 0, 100, 300, 600, ... */
export const xpForLevel = (level: number) => 50 * level * (level - 1);

export const levelOf = (xp: number) => Math.floor((1 + Math.sqrt(1 + (4 * xp) / 50)) / 2);

export const XP = { played: 10, win: 20, draw: 10, achievement: 50 } as const;

export type Outcome = "win" | "loss" | "draw" | "solo";
export type Mode = "online" | "bot";

/** A computer pays half of what a person does. */
export function matchXp(outcome: Outcome, mode: Mode): number {
    const bonus = outcome === "win" ? XP.win : outcome === "draw" ? XP.draw : 0;
    return XP.played + (mode === "bot" ? bonus / 2 : bonus);
}
