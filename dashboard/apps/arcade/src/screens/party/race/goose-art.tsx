/**
 * The goose board, drawn here: a painted path of 63 squares spiralling in from
 * the bottom left to the goose's garden in the middle, a picture on every one,
 * with a start below the first square.
 */

import { GOOSE, SCENES, SPECIAL } from "./goose-pictures";
import type { RaceArt, Spot } from "../../kit/race/track-board";
import { EFFECTS, FINISH } from "../../../lib/party/race/goose";

const CELL = 100;
const COLUMNS = 9;
const ROWS = 8;
const EDGE = 24;
const START = 90;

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
    if (progress === 0) return { x: EDGE + 120 + color * 45, y: EDGE + ROWS * CELL + 50 };
    // The garden is far larger than a square: the winner stands in its middle
    if (progress === FINISH) return { x: EDGE + 4.5 * CELL, y: EDGE + 4.5 * CELL };
    const [x, y] = CELLS[progress - 1]!;
    return { x: EDGE + (x + 0.5) * CELL, y: EDGE + (y + 0.62) * CELL };
}

/** The paper behind each kind of square. */
const FILLS: Readonly<Record<string, string>> = {
    goose: "#fed7aa",
    bridge: "#cffafe",
    inn: "#fecaca",
    well: "#dbeafe",
    maze: "#dcfce7",
    prison: "#e2e8f0",
    dice: "#f3e8ff",
    death: "#cbd5e1"
};
/** Plain squares take turns, like an old printed board. */
const PAPERS = ["#fdf6e3", "#fbeecb", "#f6f3da"];

function Tile({ square, x, y, scene }: { square: number; x: number; y: number; scene: number }) {
    const kind = EFFECTS.get(square)?.event;
    return (
        <g data-square={square} data-picture={kind ?? "scene"} transform={`translate(${EDGE + x * CELL} ${EDGE + y * CELL})`}>
            <rect x="2" y="2" width="96" height="96" rx="14" fill={kind ? FILLS[kind] : PAPERS[square % PAPERS.length]} stroke="#8b5a2b" strokeWidth="4" />
            <rect x="8" y="8" width="84" height="84" rx="10" fill="none" stroke="#c99a5b" strokeWidth="1.5" />
            {kind ? SPECIAL[kind] : SCENES[scene % SCENES.length]}
            <circle cx="21" cy="21" r="15" fill="#7c2d12" />
            <text x="21" y="28" textAnchor="middle" fontSize="20" fontWeight="800" fill="#ffffff">
                {square}
            </text>
        </g>
    );
}

const WIDTH = COLUMNS * CELL + EDGE * 2;
const HEIGHT = ROWS * CELL + EDGE * 2 + START;

/** Squares before this one that do nothing, so scenes are dealt out in turn. */
const plainBefore = (square: number) =>
    Array.from({ length: square - 1 }, (_, index) => index + 1).filter((each) => !EFFECTS.has(each)).length;

const tuft = (x: number, y: number) => (
    <path key={`${x}-${y}`} d={`M${x} ${y} q3 -12 7 0 q4 -16 8 0 q3 -10 7 0`} fill="none" stroke="#86b35b" strokeWidth="3" />
);

const scene = (
    <g>
        <rect width={WIDTH} height={HEIGHT} rx="30" fill="#5b3716" />
        <rect x="8" y="8" width={WIDTH - 16} height={HEIGHT - 16} rx="24" fill="#3f6b2a" stroke="#d9a066" strokeWidth="4" />
        {[60, 330, 420, 520, 640, 760, 860].map((x, index) => tuft(x, HEIGHT - 30 - (index % 3) * 14))}
        {/* The start: a signpost and room for the four pieces */}
        <rect x={EDGE + 4} y={EDGE + ROWS * CELL + 14} width="270" height="70" rx="35" fill="#fdf6e3" stroke="#8b5a2b" strokeWidth="4" />
        <g stroke="#5b3716" strokeWidth="4">
            <path d={`M${EDGE + 40} ${EDGE + ROWS * CELL + 74} v-48`} />
            <path d={`M${EDGE + 40} ${EDGE + ROWS * CELL + 28} h32 l-10 10 l10 10 h-32 z`} fill="#dc2626" />
        </g>
        {CELLS.slice(0, FINISH - 1).map(([x, y], index) => (
            <Tile key={index} square={index + 1} x={x} y={y} scene={plainBefore(index + 1)} />
        ))}
        {/* The goose's garden, square 63: the whole of what the path leaves free */}
        <g data-square={FINISH} data-picture="garden" transform={`translate(${EDGE} ${EDGE})`}>
            <path d="M204 204 H396 V304 H596 V496 H204 Z" fill="#a7d676" stroke="#8b5a2b" strokeWidth="8" strokeLinejoin="round" />
            <ellipse cx="400" cy="440" rx="160" ry="44" fill="#7dd3fc" stroke="#0369a1" strokeWidth="3" />
            <path d="M290 440 q18 -8 36 0 M470 450 q18 -8 36 0 M350 466 q14 -6 28 0" fill="none" stroke="#0369a1" strokeWidth="3" />
            {[
                [230, 330],
                [260, 380],
                [545, 340],
                [570, 390],
                [350, 250]
            ].map(([x, y], index) => (
                <g key={index} transform={`translate(${x} ${y})`}>
                    {[0, 72, 144, 216, 288].map((turn) => (
                        <circle key={turn} cy="-9" r="8" fill={index % 2 ? "#f472b6" : "#ffffff"} transform={`rotate(${turn})`} />
                    ))}
                    <circle r="6" fill="#facc15" />
                </g>
            ))}
            <g transform="translate(276 262) scale(2.4)">{GOOSE}</g>
            <circle cx="243" cy="243" r="28" fill="#7c2d12" stroke="#fbbf24" strokeWidth="4" />
            <text x="243" y="255" textAnchor="middle" fontSize="32" fontWeight="800" fill="#ffffff">
                {FINISH}
            </text>
        </g>
    </g>
);

export const gooseArt: RaceArt = { width: WIDTH, height: HEIGHT, pawnSize: 46, scene, spot };
