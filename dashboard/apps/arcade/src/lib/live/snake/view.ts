/** What a viewer of the garden is sent: all of it, as it is this tick. */

import { HEIGHT, WIDTH, moveTicks, type SnakeWorld } from "./sim";

export interface RibbonSight {
    readonly seat: number;
    readonly name: string;
    readonly color: number;
    /** Cells, head first. */
    readonly body: readonly number[];
    readonly alive: boolean;
    readonly score: number;
    /** How far into its next move, and the ticks a move takes, for drawing. */
    readonly progress: number;
    readonly move: number;
}

export interface SnakeFrame {
    readonly tick: number;
    readonly width: number;
    readonly height: number;
    readonly wrap: boolean;
    readonly ribbons: readonly RibbonSight[];
    readonly food: number | null;
    readonly phase: SnakeWorld["phase"];
    readonly winner: number | null;
    /** The viewer's own seat, or null for a screen that only watches. */
    readonly me: number | null;
    /** Every frame holds everything. */
    readonly full: true;
}

export function snakeFrame(world: SnakeWorld, me: number | null): SnakeFrame {
    return {
        tick: world.ticks,
        width: WIDTH,
        height: HEIGHT,
        wrap: world.options.walls === "wrap",
        ribbons: world.snakes.flatMap((snake, seat) =>
            snake.gone
                ? []
                : [
                      {
                          seat,
                          name: snake.name,
                          color: snake.color,
                          body: snake.body,
                          alive: snake.alive,
                          score: snake.score,
                          progress: Math.round(snake.progress * 100) / 100,
                          move: Math.round(moveTicks(world, snake.score) * 100) / 100
                      }
                  ]
        ),
        food: world.food,
        phase: world.phase,
        winner: world.winner,
        me,
        full: true
    };
}
