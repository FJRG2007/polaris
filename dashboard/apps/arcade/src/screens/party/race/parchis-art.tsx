/**
 * The parchis board, drawn here: a cross of four arms around the goal, a home in
 * each corner. Laid out on 25 units a side; the bottom arm is described once and
 * turned for the other three.
 */

import { PAWN_COLORS } from "../../kit/race/pawn";
import type { RaceArt, Spot } from "../../kit/race/track-board";
import { HOME } from "../../../lib/party/race/track";
import { GOAL, LAST_RING, SAFE } from "../../../lib/party/race/parchis";

const UNIT = 40;
const SIDE = 25;

interface Cell {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** A cell of the bottom arm, turned to the arm of `color`. */
function turned(cell: Cell, color: number): Cell {
    let { x, y, width, height } = cell;
    for (let step = 0; step < color; step++)
        [x, y, width, height] = [y, SIDE - x - width, height, width];
    return { x, y, width, height };
}

const column = (x: number, y: number): Cell => ({ x, y, width: 3, height: 1 });

/** Where a ring square (1 to 68) is. */
export function ringCell(square: number): Cell {
    // Eight up one column to the end of the next arm, its middle, eight back
    for (let color = 0; color < 4; color++) {
        const end = color === 0 ? 68 : color * 17;
        if (square === end) return turned(column(11, 24), color);
        const before = end - square;
        if (before >= 1 && before <= 8) return turned(column(8, 25 - before), color);
        const after = (square - (color * 17 + 1) + 68) % 68;
        if (after < 8) return turned(column(14, 24 - after), color);
    }
    return column(11, 24);
}

/** A color's own stretch: progress 64 to 70. */
const laneCell = (color: number, progress: number) =>
    turned(column(11, 23 - (progress - LAST_RING - 1)), color);

const center = (cell: Cell): Spot => ({
    x: (cell.x + cell.width / 2) * UNIT,
    y: (cell.y + cell.height / 2) * UNIT
});

/** The home of each color: bottom right, top right, top left, bottom left. */
const NESTS = [
    [17, 17],
    [17, 0],
    [0, 0],
    [0, 17]
] as const;

const SLOTS = [
    [2.6, 2.6],
    [5.4, 2.6],
    [2.6, 5.4],
    [5.4, 5.4]
] as const;

/** Where the pawns that arrived wait, in their color's quarter of the middle. */
const ARRIVED = [
    [12.5, 15.3],
    [15.3, 12.5],
    [12.5, 9.7],
    [9.7, 12.5]
] as const;

function spot(color: number, pawn: number, progress: number): Spot {
    if (progress === HOME) {
        const [x, y] = NESTS[color]!;
        const [dx, dy] = SLOTS[pawn]!;
        return { x: (x + dx) * UNIT, y: (y + dy) * UNIT };
    }
    if (progress === GOAL) {
        const [x, y] = ARRIVED[color]!;
        const across = color % 2 === 0;
        const step = (pawn - 1.5) * 0.9;
        return { x: (x + (across ? step : 0)) * UNIT, y: (y + (across ? 0 : step)) * UNIT };
    }
    if (progress > LAST_RING) return center(laneCell(color, progress));
    return center(ringCell(((color * 17 + 4 + progress) % 68) + 1));
}

function Square({ cell, fill, mark }: { cell: Cell; fill: string; mark?: number }) {
    const { x, y } = center(cell);
    return (
        <g>
            <rect
                x={cell.x * UNIT}
                y={cell.y * UNIT}
                width={cell.width * UNIT}
                height={cell.height * UNIT}
                fill={fill}
                stroke="#334155"
                strokeWidth="2"
            />
            {mark !== undefined && (
                <>
                    <circle cx={x} cy={y} r="15" fill="none" stroke="#334155" strokeWidth="3" />
                    <text
                        x={(cell.x + 0.45) * UNIT}
                        y={(cell.y + 0.6) * UNIT}
                        textAnchor="middle"
                        fontSize="15"
                        fontWeight="700"
                        fill="#334155"
                    >
                        {mark}
                    </text>
                </>
            )}
        </g>
    );
}

const scene = (
    <g>
        <rect width={SIDE * UNIT} height={SIDE * UNIT} rx="24" fill="#7c4a21" />
        {NESTS.map(([x, y], color) => (
            <g key={color}>
                <rect
                    x={x * UNIT + 8}
                    y={y * UNIT + 8}
                    width={8 * UNIT - 16}
                    height={8 * UNIT - 16}
                    rx="28"
                    fill={PAWN_COLORS[color]}
                />
                <circle cx={(x + 4) * UNIT} cy={(y + 4) * UNIT} r={3 * UNIT} fill="#fef9ee" />
                {SLOTS.map(([dx, dy]) => (
                    <circle
                        key={`${dx}-${dy}`}
                        cx={(x + dx) * UNIT}
                        cy={(y + dy) * UNIT}
                        r="30"
                        fill="none"
                        stroke={PAWN_COLORS[color]}
                        strokeWidth="6"
                    />
                ))}
            </g>
        ))}
        {Array.from({ length: 68 }, (_, index) => {
            const square = index + 1;
            // A color's start is the fifth square after its own end of the arm
            const start = [5, 22, 39, 56].indexOf(square);
            return (
                <Square
                    key={square}
                    cell={ringCell(square)}
                    fill={start >= 0 ? PAWN_COLORS[start]! : SAFE.has(square) ? "#cbd5e1" : "#fef9ee"}
                    mark={SAFE.has(square) ? square : undefined}
                />
            );
        })}
        {PAWN_COLORS.map((fill, color) =>
            Array.from({ length: 7 }, (_, index) => (
                <Square key={`${color}-${index}`} cell={laneCell(color, LAST_RING + 1 + index)} fill={fill} />
            ))
        )}
        {[
            ["8,17 17,17", 0],
            ["17,17 17,8", 1],
            ["17,8 8,8", 2],
            ["8,8 8,17", 3]
        ].map(([edge, color]) => (
            <polygon
                key={color}
                points={`${edge} 12.5,12.5`
                    .split(" ")
                    .map((point) => point.split(",").map((value) => Number(value) * UNIT).join(","))
                    .join(" ")}
                fill={PAWN_COLORS[color as number]}
                stroke="#334155"
                strokeWidth="3"
            />
        ))}
    </g>
);

export const parchisArt: RaceArt = {
    width: SIDE * UNIT,
    height: SIDE * UNIT,
    pawnSize: 46,
    scene,
    spot
};
