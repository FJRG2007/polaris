/**
 * The library covers of the party games, drawn here rather than shipped as
 * files: a party game is the app's own screens, so it has no asset folder for a
 * cover to live in. Each is a 16:9 scene of the game being played, with its own
 * background, so it reads the same in every theme.
 */

import type { ReactElement } from "react";
import type { GameDefinition } from "../games/types";
import { FOUR_COLORS, THREE_COLORS } from "./kit/palette";
import * as boards from "./party-covers-boards";
import { GooseCover, ParchisCover } from "./party-covers-race";
import { ChessCover } from "./party/chess/cover";
import { ShedCover } from "./party/shed/cover";
import { BackgammonCover, MemoryCover, MinesCover, SudokuCover } from "./party-covers-puzzles";

type PartyId = NonNullable<GameDefinition["party"]>;

function Frame({ children }: { children: React.ReactNode }) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            {children}
        </svg>
    );
}

function Quiz() {
    return (
        <Frame>
            <defs>
                <linearGradient id="quiz-bg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#3b1d8f" />
                    <stop offset="1" stopColor="#7c3aed" />
                </linearGradient>
                <radialGradient id="quiz-glow" cx="0.5" cy="0.3" r="0.6">
                    <stop offset="0" stopColor="#ffffff" stopOpacity="0.25" />
                    <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
                </radialGradient>
            </defs>
            <rect width="320" height="180" fill="url(#quiz-bg)" />
            <rect width="320" height="180" fill="url(#quiz-glow)" />
            <g fill="#ffffff" opacity="0.12">
                <circle cx="28" cy="30" r="3" />
                <circle cx="292" cy="22" r="4" />
                <circle cx="268" cy="70" r="2" />
                <circle cx="52" cy="88" r="2" />
            </g>
            <rect x="70" y="18" width="180" height="52" rx="12" fill="#ffffff" />
            <path d="M150 70 l10 12 l10 -12 z" fill="#ffffff" />
            <text
                x="160"
                y="55"
                textAnchor="middle"
                fontFamily="system-ui, sans-serif"
                fontSize="34"
                fontWeight="800"
                fill="#4c1d95"
            >
                ?
            </text>
            <g>
                <rect x="34" y="96" width="122" height="32" rx="7" fill="#e11d48" />
                <path d="M50 120 l8 -14 l8 14 z" fill="#ffffff" />
                <rect x="72" y="108" width="68" height="8" rx="4" fill="#ffffff" opacity="0.85" />
                <rect x="164" y="96" width="122" height="32" rx="7" fill="#2563eb" />
                <path d="M188 104 l8 8 l-8 8 l-8 -8 z" fill="#ffffff" />
                <rect x="202" y="108" width="68" height="8" rx="4" fill="#ffffff" opacity="0.85" />
                <rect x="34" y="134" width="122" height="32" rx="7" fill="#d97706" />
                <circle cx="58" cy="150" r="7" fill="#ffffff" />
                <rect x="72" y="146" width="68" height="8" rx="4" fill="#ffffff" opacity="0.85" />
                <rect x="164" y="134" width="122" height="32" rx="7" fill="#16a34a" />
                <rect x="181" y="143" width="14" height="14" rx="2" fill="#ffffff" />
                <rect x="202" y="146" width="68" height="8" rx="4" fill="#ffffff" opacity="0.85" />
                <circle cx="276" cy="150" r="9" fill="#ffffff" />
                <path
                    d="M271 150 l4 4 l7 -8"
                    stroke="#16a34a"
                    strokeWidth="2.5"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
            </g>
        </Frame>
    );
}

function ThreeInARow() {
    const cell = 34;
    const left = 109;
    const top = 39;
    const X = (col: number, row: number) => {
        const x = left + col * cell + cell / 2;
        const y = top + row * cell + cell / 2;
        return (
            <g
                key={`x${col}${row}`}
                stroke={THREE_COLORS.seats[0]}
                strokeWidth="5"
                strokeLinecap="round"
            >
                <line x1={x - 9} y1={y - 9} x2={x + 9} y2={y + 9} />
                <line x1={x + 9} y1={y - 9} x2={x - 9} y2={y + 9} />
            </g>
        );
    };
    const O = (col: number, row: number) => (
        <circle
            key={`o${col}${row}`}
            cx={left + col * cell + cell / 2}
            cy={top + row * cell + cell / 2}
            r="10"
            fill="none"
            stroke={THREE_COLORS.seats[1]}
            strokeWidth="5"
        />
    );
    return (
        <Frame>
            <defs>
                <linearGradient id="three-bg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#0f172a" />
                    <stop offset="1" stopColor={THREE_COLORS.board[1]} />
                </linearGradient>
            </defs>
            <rect width="320" height="180" fill="url(#three-bg)" />
            <rect
                x={left - 10}
                y={top - 10}
                width={cell * 3 + 20}
                height={cell * 3 + 20}
                rx="14"
                fill="#ffffff"
                opacity="0.06"
            />
            <g stroke={THREE_COLORS.grid} strokeWidth="3" strokeLinecap="round" opacity="0.8">
                <line x1={left + cell} y1={top + 2} x2={left + cell} y2={top + cell * 3 - 2} />
                <line
                    x1={left + cell * 2}
                    y1={top + 2}
                    x2={left + cell * 2}
                    y2={top + cell * 3 - 2}
                />
                <line x1={left + 2} y1={top + cell} x2={left + cell * 3 - 2} y2={top + cell} />
                <line
                    x1={left + 2}
                    y1={top + cell * 2}
                    x2={left + cell * 3 - 2}
                    y2={top + cell * 2}
                />
            </g>
            {X(0, 0)}
            {O(1, 0)}
            {X(1, 1)}
            {O(2, 0)}
            {O(0, 2)}
            {X(2, 2)}
            <line
                x1={left + 8}
                y1={top + 8}
                x2={left + cell * 3 - 8}
                y2={top + cell * 3 - 8}
                stroke={THREE_COLORS.line}
                strokeWidth="5"
                strokeLinecap="round"
                opacity="0.9"
            />
            <g fill={THREE_COLORS.seats[0]} opacity="0.35">
                <circle cx="40" cy="40" r="16" />
            </g>
            <g fill="none" stroke={THREE_COLORS.seats[1]} strokeWidth="4" opacity="0.35">
                <circle cx="282" cy="138" r="16" />
            </g>
        </Frame>
    );
}

function FourInARow() {
    const cols = 7;
    const rows = 5;
    const gap = 24;
    const left = 160 - ((cols - 1) * gap) / 2;
    const top = 46;
    const board: string[] = [".......", ".......", "...y...", "..ryr..", ".ryyrr."];
    const color = (cellChar: string) =>
        cellChar === "r"
            ? FOUR_COLORS.seats[0]
            : cellChar === "y"
              ? FOUR_COLORS.seats[1]
              : FOUR_COLORS.hole;
    return (
        <Frame>
            <defs>
                <linearGradient id="four-bg" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#1e1b4b" />
                    <stop offset="1" stopColor="#0f172a" />
                </linearGradient>
                <linearGradient id="four-board" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={FOUR_COLORS.board[0]} />
                    <stop offset="1" stopColor={FOUR_COLORS.board[1]} />
                </linearGradient>
            </defs>
            <rect width="320" height="180" fill="url(#four-bg)" />
            <rect
                x={left - 18}
                y={top - 16}
                width={(cols - 1) * gap + 36}
                height={(rows - 1) * gap + 32}
                rx="10"
                fill="url(#four-board)"
            />
            {board.flatMap((line, row) =>
                [...line].map((cellChar, col) => (
                    <circle
                        key={`${row}-${col}`}
                        cx={left + col * gap}
                        cy={top + row * gap}
                        r="9.5"
                        fill={color(cellChar)}
                    />
                ))
            )}
            <circle cx={left + 4 * gap} cy="15" r="9.5" fill={FOUR_COLORS.seats[0]} />
            <rect
                x={left - 26}
                y={top + (rows - 1) * gap + 16}
                width={(cols - 1) * gap + 52}
                height="6"
                rx="3"
                fill={FOUR_COLORS.foot}
            />
        </Frame>
    );
}

function SeaBattle() {
    return (
        <Frame>
            <defs>
                <linearGradient id="sea-bg" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#0c4a6e" />
                    <stop offset="1" stopColor="#082f49" />
                </linearGradient>
                <pattern id="sea-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                    <path
                        d="M20 0 H0 V20"
                        fill="none"
                        stroke="#7dd3fc"
                        strokeWidth="0.6"
                        opacity="0.35"
                    />
                </pattern>
                <radialGradient id="sea-blast" cx="0.5" cy="0.5" r="0.5">
                    <stop offset="0" stopColor="#fef08a" />
                    <stop offset="0.5" stopColor="#f97316" />
                    <stop offset="1" stopColor="#f97316" stopOpacity="0" />
                </radialGradient>
            </defs>
            <rect width="320" height="180" fill="url(#sea-bg)" />
            <rect width="320" height="180" fill="url(#sea-grid)" />
            <g fill="none" stroke="#bae6fd" strokeWidth="1.5" strokeLinecap="round" opacity="0.35">
                <path d="M20 150 q10 -6 20 0 t20 0 t20 0" />
                <path d="M220 40 q10 -6 20 0 t20 0 t20 0" />
                <path d="M200 160 q10 -6 20 0 t20 0" />
            </g>
            <g>
                <path d="M60 104 h96 l-12 18 h-74 z" fill="#64748b" />
                <rect x="88" y="92" width="34" height="12" rx="2" fill="#94a3b8" />
                <rect x="100" y="80" width="8" height="12" fill="#cbd5e1" />
                <path d="M60 104 h96" stroke="#e2e8f0" strokeWidth="1.5" />
            </g>
            <g>
                <path d="M200 72 h60 l-8 12 h-44 z" fill="#475569" />
                <rect x="220" y="63" width="18" height="9" rx="2" fill="#94a3b8" />
            </g>
            <circle cx="132" cy="100" r="22" fill="url(#sea-blast)" />
            <g stroke="#fde047" strokeWidth="2" strokeLinecap="round">
                <line x1="132" y1="74" x2="132" y2="82" />
                <line x1="156" y1="100" x2="148" y2="100" />
                <line x1="112" y1="84" x2="117" y2="89" />
            </g>
            <g fill="none" stroke="#e0f2fe" strokeWidth="2" opacity="0.8">
                <circle cx="250" cy="128" r="6" />
                <circle cx="250" cy="128" r="12" opacity="0.5" />
            </g>
            <g stroke="#f87171" strokeWidth="2.5" strokeLinecap="round">
                <line x1="40" y1="34" x2="52" y2="46" />
                <line x1="52" y1="34" x2="40" y2="46" />
            </g>
        </Frame>
    );
}

/** A six-slice wheel with its pointer, and a token beside it. */
function TriviaCover() {
    const slices = ["#0369a1", "#a16207", "#15803d", "#c2410c", "#be185d", "#6d28d9"];
    const at = (index: number) => {
        const angle = (index / slices.length) * 2 * Math.PI;
        return `${(160 + 74 * Math.sin(angle)).toFixed(1)} ${(96 - 74 * Math.cos(angle)).toFixed(1)}`;
    };
    return (
        <Frame>
            <rect width="320" height="180" fill="#1e1b4b" />
            <circle cx="160" cy="96" r="80" fill="#ffffff" />
            {slices.map((color, index) => (
                <path
                    key={color}
                    d={`M160 96L${at(index)}A74 74 0 0 1 ${at(index + 1)}Z`}
                    fill={color}
                />
            ))}
            <circle cx="160" cy="96" r="16" fill="#ffffff" />
            <path d="M149 8h22l-11 24z" fill="#facc15" />
            <g fill="#facc15">
                <circle cx="42" cy="44" r="5" />
                <circle cx="276" cy="134" r="7" />
                <circle cx="56" cy="138" r="3" />
                <circle cx="268" cy="36" r="4" />
            </g>
        </Frame>
    );
}

const COVERS: Readonly<Record<PartyId, () => ReactElement>> = {
    quiz: Quiz,
    trivia: TriviaCover,
    three: ThreeInARow,
    four: FourInARow,
    sea: SeaBattle,
    gomoku: boards.GomokuCover,
    reversi: boards.ReversiCover,
    checkers: boards.CheckersCover,
    chess: ChessCover,
    shed: ShedCover,
    dots: boards.DotsCover,
    mancala: boards.MancalaCover,
    parchis: ParchisCover,
    goose: GooseCover,
    memory: MemoryCover,
    mines: MinesCover,
    sudoku: SudokuCover,
    backgammon: BackgammonCover
};

/** A party game's cover; decorative, since the card names the game under it. */
export function PartyCover({ party }: { party: PartyId }) {
    const Cover = COVERS[party];
    return <Cover />;
}
