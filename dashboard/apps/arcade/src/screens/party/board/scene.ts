/**
 * What a board classic hands the shared board view: its art, drawn in its own
 * units, and the places on it that can be pressed. The view does the rest the
 * same for all of them: fitting, pressing, focus and preview.
 */

import type { ReactNode } from "react";
import type { Position, Seat } from "../../../lib/party/boards/types";

export interface Target {
    readonly id: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly label: string;
    /** Pressing it plays this move. */
    readonly move?: number;
    /** Pressing it picks up what is on this cell. */
    readonly select?: number;
    readonly selected?: boolean;
    /** Where a remote or a pad starts. */
    readonly cursor?: boolean;
}

export interface SceneInput {
    readonly position: Position;
    /** Turned around, so the second player sits at the bottom. */
    readonly flip: boolean;
    readonly selected: number | null;
    /** The target pointed at or focused. */
    readonly aimed: number | null;
    /** The moves this viewer may make now. */
    readonly moves: readonly number[];
    readonly names: readonly string[];
    /** The place in the game's colors that a seat is drawn with. */
    readonly tone: (seat: number) => number;
    readonly t: (key: string, values?: Record<string, string | number>) => string;
}

export interface Scene {
    readonly width: number;
    readonly height: number;
    readonly art: ReactNode;
    readonly targets: readonly Target[];
}

export interface BoardArt {
    readonly scene: (input: SceneInput) => Scene;
    /** A seat's piece in a 100x100 box, for the line under the players. */
    readonly mark: (seat: Seat) => ReactNode;
    /** What the line counts for a seat, in games that count something. */
    readonly count?: (position: Position, seat: Seat) => number;
}

/** Turns an SVG element around its own middle when animated. */
export const ON_ITSELF = { transformBox: "fill-box", transformOrigin: "center" } as const;
