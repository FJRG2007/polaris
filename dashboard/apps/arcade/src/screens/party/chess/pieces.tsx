/** Polaris's own chess set, each piece drawn in a 100x100 box. */

import { CHESS_COLORS } from "../../kit/palette";
import type { Color } from "../../../lib/party/chess/board";

/** The foot every piece stands on. */
const FOOT = "M24 90v-7q0-4 5-5h42q5 1 5 5v7z";

/** By piece kind: pawn, knight, bishop, rook, queen, king. */
const BODIES: Readonly<Record<number, string>> = {
    1: "M50 18a13 13 0 0 1 8 23q7 2 7 6t-7 5q1 16 13 26H29q12-10 13-26q-7-1-7-5t7-6a13 13 0 0 1 8-23z",
    2: "M31 78q0-15 13-24q5-4 4-9q-8 8-16 9q-9 1-12-7q-1-5 6-12l12-15q4-5 9-6l1-8l8 8q22 6 22 33q0 17-6 31z",
    3: "M50 10a6 6 0 0 1 4 10q15 12 15 26q0 9-8 14l3 6H36l3-6q-8-5-8-14q0-14 15-26a6 6 0 0 1 4-10zM37 66h26q1 8 8 12H29q7-4 8-12z",
    4: "M26 22h11v8h8v-8h10v8h8v-8h11v18l-8 7l2 24l6 7v0H26l6-7l2-24l-8-7z",
    5: "M20 32l15 20l2-30l9 27l4-33l4 33l9-27l2 30l15-20l-10 36q4 4 2 10H28q-2-6 2-10z",
    6: "M46 8h8v8h8v8h-8v9q8 1 12 9q12-7 17 4q4 12-15 22l4 10H28l4-10q-19-10-15-22q5-11 17-4q4-8 12-9v-9h-8v-8h8z"
};

/** Lines that give a piece its face, drawn over its body. */
const DETAILS: Readonly<Record<number, string>> = {
    1: "M41 52h18",
    2: "M50 24q14 8 12 30M37 33h.5M22 46l7-3",
    3: "M50 30v18M42 39h16M37 66h26",
    4: "M34 40h32M36 71h28",
    5: "M30 68q20-7 40 0M26 27h.1M37 17h.1M50 11h.1M63 17h.1M74 27h.1",
    6: "M32 68q18-7 36 0M50 33v27"
};

export function Piece({ kind, color }: { kind: number; color: Color }) {
    const side = color === 1 ? CHESS_COLORS.white : CHESS_COLORS.black;
    return (
        <g strokeLinejoin="round" strokeLinecap="round">
            <path d={BODIES[kind]} fill={side.fill} stroke={side.edge} strokeWidth="3.5" />
            <path d={FOOT} fill={side.fill} stroke={side.edge} strokeWidth="3.5" />
            <path d={DETAILS[kind]} fill="none" stroke={side.line} strokeWidth="4" />
        </g>
    );
}

export function PieceIcon({
    kind,
    color,
    className
}: {
    kind: number;
    color: Color;
    className?: string;
}) {
    return (
        <svg viewBox="0 0 100 100" aria-hidden className={className}>
            <Piece kind={kind} color={color} />
        </svg>
    );
}
