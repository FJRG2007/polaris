/** Where each tile of a chain lies on a table: a snake that runs one way,
 *  turns down through a standing tile and runs back. Units are half a tile. */

import type { Laid } from "./rules";

export interface Placed {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** The values read left to right, or top to bottom when standing. */
    readonly first: number;
    readonly second: number;
}

export interface Snake {
    readonly tiles: readonly Placed[];
    readonly width: number;
    readonly height: number;
}

/** From one row to the next: the row itself and a standing tile under it. */
const DROP = 3;

/** `columns` is the width of the table, at least four. */
export function snake(chain: readonly Laid[], columns: number): Snake {
    const tiles: Placed[] = [];
    let way = 1;
    // The free edge of the running row, on the side it grows toward
    let x = 0;
    let y = 0;
    for (const laid of chain) {
        if ((way > 0 ? columns - x : x) < 2) {
            // No room left: stand a tile under the last one and run back
            const left = way > 0 ? x - 1 : x;
            tiles.push({ x: left, y: y + 1, width: 1, height: 2, first: laid.a, second: laid.b });
            y += DROP;
            way = -way;
            x = way > 0 ? left : left + 1;
            continue;
        }
        tiles.push({
            x: way > 0 ? x : x - 2,
            y,
            width: 2,
            height: 1,
            first: way > 0 ? laid.a : laid.b,
            second: way > 0 ? laid.b : laid.a
        });
        x += way * 2;
    }
    const height = Math.max(1, ...tiles.map((tile) => tile.y + tile.height));
    return { tiles, width: columns, height };
}
