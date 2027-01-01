/** What the real-time games share: their names, the tick and the wire. */

export const LIVE_KINDS = ["tidepool", "fireflies", "snake"] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

/** Simulation steps a second, on the server and on a device alike. */
export const TICK_RATE = 20;
export const TICK_SECONDS = 1 / TICK_RATE;
export const TICK_MS = 1000 / TICK_RATE;

/** What a player wants to do. Never where they are: the simulation alone moves. */
export interface LiveInput {
    /** Tide pool: the way to swim, each -1..1. */
    readonly x?: number;
    readonly y?: number;
    readonly split?: boolean;
    readonly eject?: boolean;
    /** Fireflies and ribbons: 0 up, 1 left, 2 down, 3 right. */
    readonly dir?: number;
}
