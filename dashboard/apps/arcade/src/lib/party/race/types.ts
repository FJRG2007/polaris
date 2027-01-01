/**
 * What the race games share: pawns that run a track by the throw of dice. The
 * state is plain data, so it travels to every screen as it is, and each game's
 * rules move it on.
 */

import type { HouseRules, RuleOptions } from "../rules/options";

export const RACE_KINDS = ["parchis", "goose"] as const;
export type RaceKind = (typeof RACE_KINDS)[number];

export const MAX_RACE_PLAYERS = 8;

/** What the last step did, for the screens to animate, sound and tell. */
export type RaceEvent =
    | "roll"
    | "move"
    | "leave"
    | "capture"
    | "barrier"
    | "home"
    | "penalty"
    | "stuck"
    | "goose"
    | "bridge"
    | "dice"
    | "inn"
    | "well"
    | "maze"
    | "prison"
    | "death";

export interface PawnRef {
    readonly seat: number;
    readonly pawn: number;
}

export interface RaceState {
    /** Per seat, how far along its own way each pawn is; -1 is still at home. */
    readonly pawns: readonly (readonly number[])[];
    readonly turn: number;
    /** Whether the seat to play throws the dice or moves a pawn next. */
    readonly step: "roll" | "move";
    /** The faces last thrown. */
    readonly dice: readonly number[];
    /** The values of them still to be moved. */
    readonly pending: readonly number[];
    /** Squares won by a capture or a pawn arriving, to be moved first. */
    readonly bonus: readonly number[];
    /** Whether the same seat throws again once it has moved. */
    readonly again: boolean;
    /** Throws in a row that gave another one. */
    readonly streak: number;
    /** Each seat's color, where players may choose: it says where they start. */
    readonly colors?: readonly number[];
    /** Turns each seat still has to miss. */
    readonly skips: readonly number[];
    /** The pawn moved last, by anyone. */
    readonly last: PawnRef | null;
    /** The pawn the last move sent home, if it sent one. */
    readonly captured?: PawnRef | null;
    /** The squares that pawn stepped through, its start first. */
    readonly trail: readonly number[];
    readonly winner: number | null;
    /** The seats that have come in, first first, where all places are played for. */
    readonly finished?: readonly number[];
    /** Everyone who won, where a team did. */
    readonly winners?: readonly number[];
    /** Throws made: tells two alike apart. */
    readonly rolls: number;
    /** Steps made, throws and moves. */
    readonly ply: number;
    readonly events: readonly RaceEvent[];
    /** Whose step the events are about. */
    readonly actor: number;
}

export type BotLevel = "easy" | "hard";

export interface RaceRules {
    readonly options: RuleOptions;
    readonly start: (seats: number, first: number, rules?: HouseRules) => RaceState;
    /** How many dice the seat to play throws. */
    readonly diceCount: (state: RaceState, rules: HouseRules) => number;
    /** The state after the throw of `faces`. */
    readonly roll: (state: RaceState, faces: readonly number[], rules: HouseRules) => RaceState;
    /** The legal moves of the seat to play; none while it has to throw. */
    readonly moves: (state: RaceState, rules: HouseRules) => number[];
    /** The state after `move`, which has to be one of `moves`. */
    readonly apply: (state: RaceState, move: number, rules: HouseRules) => RaceState;
    /** The computer's pick among `moves`. */
    readonly bot: (
        state: RaceState,
        rules: HouseRules,
        level: BotLevel,
        random: () => number
    ) => number;
}

/** A move on the wire: which pawn, and by how many squares (under 32). */
export const encodeMove = (pawn: number, value: number) => pawn * 32 + value;
export const decodeMove = (move: number) => ({ pawn: Math.floor(move / 32), value: move % 32 });
