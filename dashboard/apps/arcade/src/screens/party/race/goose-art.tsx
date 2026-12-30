/**
 * The goose board, drawn here: 63 squares spiralling in from the bottom left to
 * the garden in the middle, with a start below the first square.
 */

import type { RaceArt, Spot } from "../../kit/race/track-board";
import { EFFECTS, FINISH } from "../../../lib/party/race/goose";

const CELL = 100;
const COLUMNS = 9;
const ROWS = 8;

/** The cell of each square from 1: around the edge and inwards. */
function spiral(): (readonly [number, number])[] {
    const cells: (readonly [number, number])[] = [];
    let left = 0;
    let right = COLUMNS - 1;
    let top = 0;
    let bottom = ROWS - 1;
    while (cells.length < FINISH) {
        for (let x = left; x <= right; x++) cells.push([x, bottom]);
        for (let y = bottom - 1; y >= top; y--) cells.push([right, y]);
        for (let x = right - 1; x >= left; x--) cells.push([x, top]);
        for (let y = top + 1; y < bottom; y++) cells.push([left, y]);
        left++;
        right--;
        top++;
        bottom--;
    }
    return cells.slice(0, FINISH);
}

const CELLS = spiral();

function spot(color: number, _pawn: number, progress: number): Spot {
    if (progress === 0) return { x: 40 + color * 45, y: ROWS * CELL + 40 };
    const [x, y] = CELLS[progress - 1]!;
    return { x: (x + 0.5) * CELL, y: (y + 0.62) * CELL };
}

/** A small drawing for what a square does, in a 100x100 box. */
const ICONS: Readonly<Record<string, React.ReactNode>> = {
    goose: (
        <g fill="#ffffff" stroke="#7c2d12" strokeWidth="3">
            <ellipse cx="44" cy="66" rx="28" ry="18" />
            <path d="M60 62 C78 52 60 40 66 28 C70 20 82 22 82 32 C82 40 74 42 76 50 C78 62 72 70 62 72" />
            <path d="M80 28 l14 6 l-13 4 z" fill="#f97316" />
            <circle cx="73" cy="30" r="2" fill="#0f172a" />
        </g>
    ),
    bridge: (
        <g fill="none" stroke="#7c2d12" strokeWidth="7" strokeLinecap="round">
            <path d="M14 76 Q50 26 86 76" />
            <path d="M14 60 Q50 10 86 60 M30 40 v18 M50 36 v18 M70 40 v18" strokeWidth="4" />
        </g>
    ),
    inn: (
        <g stroke="#7c2d12" strokeWidth="4">
            <path d="M22 50 L50 28 L78 50 V82 H22 Z" fill="#fde68a" />
            <rect x="42" y="60" width="16" height="22" fill="#b45309" />
        </g>
    ),
    well: (
        <g stroke="#334155" strokeWidth="4">
            <ellipse cx="50" cy="66" rx="30" ry="14" fill="#1e3a8a" />
            <path d="M24 66 V34 H76 V66 M20 34 L50 18 L80 34" fill="none" />
        </g>
    ),
    maze: (
        <path
            d="M20 24 H80 V80 H32 V40 H66 V66 H46 V54"
            fill="none"
            stroke="#166534"
            strokeWidth="6"
            strokeLinecap="round"
        />
    ),
    prison: (
        <g stroke="#334155" strokeWidth="6" strokeLinecap="round">
            <path d="M22 30 H78 M22 80 H78 M32 30 V80 M50 30 V80 M68 30 V80" />
        </g>
    ),
    dice: (
        <g fill="#f8fafc" stroke="#0f172a" strokeWidth="4">
            <rect x="18" y="34" width="34" height="34" rx="7" />
            <rect x="48" y="50" width="34" height="34" rx="7" />
            <g fill="#0f172a" stroke="none">
                <circle cx="35" cy="51" r="5" />
                <circle cx="57" cy="59" r="4" />
                <circle cx="73" cy="75" r="4" />
            </g>
        </g>
    ),
    death: (
        <g stroke="#0f172a" strokeWidth="4" fill="#f1f5f9">
            <path d="M24 50 a26 24 0 1 1 52 0 q0 12 -10 16 v12 h-32 v-12 q-10 -4 -10 -16 z" />
            <circle cx="39" cy="50" r="7" fill="#0f172a" />
            <circle cx="61" cy="50" r="7" fill="#0f172a" />
        </g>
    )
};

const FILLS: Readonly<Record<string, string>> = {
    goose: "#fdba74",
    bridge: "#a5f3fc",
    inn: "#fecaca",
    well: "#bfdbfe",
    maze: "#bbf7d0",
    prison: "#cbd5e1",
    dice: "#e9d5ff",
    death: "#94a3b8"
};

const scene = (
    <g>
        <rect width={COLUMNS * CELL} height={ROWS * CELL + 80} rx="24" fill="#14532d" />
        <rect x="6" y={ROWS * CELL + 8} width="220" height="64" rx="32" fill="#fef9ee" />
        {CELLS.map(([x, y], index) => {
            const square = index + 1;
            // The end is the goose's own garden
            const kind = square === FINISH ? "goose" : EFFECTS.get(square)?.event;
            return (
                <g key={square} data-square={square} transform={`translate(${x * CELL} ${y * CELL})`}>
                    <rect
                        x="3"
                        y="3"
                        width={CELL - 6}
                        height={CELL - 6}
                        rx="14"
                        fill={kind ? FILLS[kind] : "#fef9ee"}
                    />
                    {kind && ICONS[kind]}
                    <text x="12" y="28" fontSize="22" fontWeight="800" fill="#0f172a">
                        {square}
                    </text>
                </g>
            );
        })}
        <g transform={`translate(${3 * CELL} ${3 * CELL})`}>
            <rect x="6" y="6" width={3 * CELL - 12} height={2 * CELL - 12} rx="60" fill="#38bdf8" />
            <g transform="translate(50 -10) scale(2)">{ICONS.goose}</g>
        </g>
    </g>
);

export const gooseArt: RaceArt = {
    width: COLUMNS * CELL,
    height: ROWS * CELL + 80,
    pawnSize: 46,
    scene,
    spot
};
