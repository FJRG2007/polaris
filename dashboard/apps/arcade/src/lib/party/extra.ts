/** What the party games with their own state machine share: Scribble Chain, the
 *  party wheel, who is most likely and higher or lower. */

import type { HouseRules } from "./rules/options";

export const EXTRA_KINDS = ["telephone", "wheel", "likely", "hilo"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];

export const isExtraKind = (kind: string): kind is ExtraKind =>
    (EXTRA_KINDS as readonly string[]).includes(kind);

export interface Seated {
    readonly id: string;
    readonly name: string;
}

export interface Context {
    readonly players: readonly Seated[];
    readonly rules: HouseRules;
    readonly now: number;
    readonly random: () => number;
    /** False on one shared device, where no clock runs while it changes hands. */
    readonly timed: boolean;
}

export interface Actor {
    readonly host: boolean;
    readonly playerId: string | null;
}

export interface ExtraBase {
    readonly deadline: number | null;
    readonly over: boolean;
    /** Counts the moves made, so a round somebody played in is told apart. */
    readonly ply: number;
    readonly scores: Readonly<Record<string, number>>;
    readonly winnerIds: readonly string[] | null;
}

/** The ids with the highest score; everybody where nobody scored. */
export function best(ids: readonly string[], scores: Readonly<Record<string, number>>): string[] {
    const top = Math.max(0, ...ids.map((id) => scores[id] ?? 0));
    return ids.filter((id) => (scores[id] ?? 0) === top);
}

export function shuffled(count: number, random: () => number): number[] {
    const order = Array.from({ length: count }, (_, index) => index);
    for (let at = count - 1; at > 0; at -= 1) {
        const other = Math.floor(random() * (at + 1));
        [order[at], order[other]] = [order[other]!, order[at]!];
    }
    return order;
}
