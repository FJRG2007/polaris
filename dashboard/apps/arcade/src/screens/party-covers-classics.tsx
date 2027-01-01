/** The library covers of the five dice, the bluffing dice and the solitaire. */

import { FrenchBack, FrenchFace } from "./kit/cards/french";

const PIPS: Readonly<Record<number, readonly (readonly [number, number])[]>> = {
    1: [[20, 20]],
    3: [[10, 10], [20, 20], [30, 30]],
    5: [[10, 10], [30, 10], [20, 20], [10, 30], [30, 30]],
    6: [[10, 9], [30, 9], [10, 20], [30, 20], [10, 31], [30, 31]]
};

function CoverDie({ x, y, face, turn = 0 }: { x: number; y: number; face: number; turn?: number }) {
    return (
        <g transform={`translate(${x} ${y}) rotate(${turn} 20 20)`}>
            <rect width="40" height="40" rx="9" fill="#ffffff" stroke="#0f172a" strokeWidth="2" />
            {PIPS[face]!.map(([cx, cy]) => (
                <circle key={`${cx}.${cy}`} cx={cx} cy={cy} r="4" fill="#0f172a" />
            ))}
        </g>
    );
}

function Frame({ ground, children }: { ground: string; children: React.ReactNode }) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill={ground} />
            {children}
        </svg>
    );
}

export function DiceSheetCover() {
    return (
        <Frame ground="#9a3412">
            <rect x="28" y="16" width="104" height="148" rx="8" fill="#fef3c7" />
            {[0, 1, 2, 3, 4, 5].map((line) => (
                <g key={line} transform={`translate(40 ${34 + line * 22})`}>
                    <rect width="48" height="6" rx="3" fill="#92400e" />
                    <rect x="60" width="20" height="6" rx="3" fill={line < 3 ? "#16a34a" : "#d6d3d1"} />
                </g>
            ))}
            <CoverDie x={160} y={34} face={5} turn={-12} />
            <CoverDie x={212} y={28} face={5} turn={9} />
            <CoverDie x={262} y={46} face={5} turn={-6} />
            <CoverDie x={178} y={104} face={5} turn={14} />
            <CoverDie x={238} y={108} face={5} turn={-9} />
        </Frame>
    );
}

export function BluffCover() {
    return (
        <Frame ground="#7f1d1d">
            {[34, 220].map((x) => (
                <g key={x} transform={`translate(${x} 36)`}>
                    <path d="M14 0h38l14 98a8 8 0 0 1-8 10H8a8 8 0 0 1-8-10Z" fill="#d97706" />
                    <path d="M5 74h56" stroke="#78350f" strokeWidth="8" />
                </g>
            ))}
            <CoverDie x={116} y={94} face={1} turn={-14} />
            <CoverDie x={166} y={106} face={6} turn={11} />
            <text x="160" y="62" textAnchor="middle" fontSize="40" fontWeight="900" fill="#fde68a">
                ?
            </text>
        </Frame>
    );
}

export function SolitaireCover() {
    return (
        <Frame ground="#166534">
            {[0, 1, 2, 3].map((column) => (
                <g key={column} transform={`translate(${52 + column * 58} 18)`}>
                    {Array.from({ length: column }, (_, at) => (
                        <svg key={at} y={at * 10} width="46" height="64">
                            <FrenchBack />
                        </svg>
                    ))}
                    <svg y={column * 10} width="46" height="64">
                        <FrenchFace card={[12, 24, 10, 48][column]!} />
                    </svg>
                </g>
            ))}
        </Frame>
    );
}
