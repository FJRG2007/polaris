/** What a viewer of a maze is sent: everyone's place, and the dew gathered since
 *  the last frame. The whole maze is in sight, so nothing else is held back. */

import type { MazeId } from "./boards";
import { TOADS, runnerSpeed, type Maze, type Phase } from "./sim";

export type RunnerSight = readonly [
    x: number,
    y: number,
    dir: number,
    name: string,
    score: number,
    safe: 0 | 1
];
export type ToadSight = readonly [
    x: number,
    y: number,
    dir: number,
    /** 0 hunting, 1 frightened, 2 about to recover, 3 eyes. */
    mood: 0 | 1 | 2 | 3,
    name: string | null,
    score: number
];

export interface MazeFrame {
    readonly tick: number;
    readonly maze: MazeId;
    /** The viewer's own actor, or null for a screen that only watches. */
    readonly me: { side: "runner" | "toad"; index: number } | null;
    /** Tiles whose dew is gone: all of them when `full`, else the new ones. */
    readonly full?: boolean;
    readonly eaten: readonly number[];
    readonly runners: readonly RunnerSight[];
    readonly toads: readonly ToadSight[];
    readonly bonus: number | null;
    readonly level: number;
    readonly lives: number;
    readonly phase: Phase;
    readonly speed: number;
    readonly winner: Maze["winner"];
}

export interface MazeViewState {
    sent: number;
    level: number;
    frames: number;
}

export const newMazeView = (): MazeViewState => ({ sent: 0, level: 0, frames: 0 });

const round = (value: number) => Math.round(value * 100) / 100;

export function mazeFrame(maze: Maze, state: MazeViewState, me: MazeFrame["me"]): MazeFrame {
    const full = !state.frames || state.level !== maze.level;
    // A set keeps the order things were added, so the new ones are at its end
    const eaten = [...maze.eaten].slice(full ? 0 : state.sent);
    state.sent = maze.eaten.size;
    state.level = maze.level;
    state.frames++;
    return {
        tick: maze.tick,
        maze: maze.board.id,
        me,
        ...(full ? { full: true } : {}),
        eaten,
        runners: maze.runners.map((each) => [
            round(each.x),
            round(each.y),
            each.dir,
            each.name,
            each.score,
            each.safe ? 1 : 0
        ]),
        toads: TOADS.map((_, index) => {
            const toad = maze.toads[index]!;
            const mood = toad.eyes ? 3 : !toad.fright ? 0 : toad.fright < 40 ? 2 : 1;
            return [round(toad.x), round(toad.y), toad.dir, mood, toad.name, toad.score] as const;
        }),
        bonus: maze.bonus?.at ?? null,
        level: maze.level,
        lives: maze.lives,
        phase: maze.phase,
        speed: round(runnerSpeed(maze)),
        winner: maze.winner
    };
}
