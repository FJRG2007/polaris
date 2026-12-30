/** The library cover of chess: a corner of a game on its board. */

import { Piece } from "./pieces";
import { CHESS_COLORS } from "../../kit/palette";

/** Column, row, kind and color of each piece in the scene. */
const SCENE = [
    [1, 0, 4, -1],
    [4, 0, 6, -1],
    [3, 1, 1, -1],
    [5, 1, 1, -1],
    [2, 2, 2, -1],
    [6, 2, 5, 1],
    [3, 3, 3, 1],
    [4, 4, 1, 1],
    [2, 4, 2, 1],
    [1, 5, 1, 1],
    [6, 5, 6, 1]
] as const;

export function ChessCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#1c1410" />
            {Array.from({ length: 48 }, (_, cell) => {
                const column = cell % 8;
                const row = Math.floor(cell / 8);
                return (
                    <rect
                        key={cell}
                        x={40 + column * 30}
                        y={row * 30}
                        width="30"
                        height="30"
                        fill={(column + row) % 2 ? CHESS_COLORS.dark : CHESS_COLORS.light}
                    />
                );
            })}
            {SCENE.map(([column, row, kind, color]) => (
                <g
                    key={`${column}-${row}`}
                    transform={`translate(${40 + column * 30} ${row * 30}) scale(.3)`}
                >
                    <Piece kind={kind} color={color} />
                </g>
            ))}
        </svg>
    );
}
