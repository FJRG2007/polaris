/** The library covers of Bingo and Dominoes. */

import { StandingTile, TileShape } from "./party/dominoes/tile";

const CARD = [
    [7, 0, 23, 0, 41, 0, 62, 0, 85],
    [0, 14, 0, 36, 0, 55, 0, 71, 88],
    [9, 0, 28, 0, 47, 0, 68, 79, 0]
];
const MARKED = new Set([7, 23, 41, 62, 85]);

export function BingoCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#881337" />
            <rect x="22" y="70" width="276" height="96" rx="10" fill="#ffe4e6" />
            {CARD.flatMap((row, y) =>
                row.map((number, x) => (
                    <g key={`${x}-${y}`} transform={`translate(${26 + x * 30} ${74 + y * 30})`}>
                        <rect width="28" height="28" rx="4" fill={number ? "#ffffff" : "#fecdd3"} />
                        {MARKED.has(number) && <circle cx="14" cy="14" r="12" fill="#fb7185" />}
                        {number > 0 && (
                            <text
                                x="14"
                                y="20"
                                textAnchor="middle"
                                fontFamily="system-ui, sans-serif"
                                fontSize="15"
                                fontWeight="800"
                                fill="#0f172a"
                            >
                                {number}
                            </text>
                        )}
                    </g>
                ))
            )}
            {(
                [
                    [96, 34, 27, "#f59e0b", 41],
                    [160, 36, 30, "#38bdf8", 62],
                    [224, 34, 27, "#4ade80", 85]
                ] as const
            ).map(([x, y, radius, color, number]) => (
                <g key={number}>
                    <circle cx={x} cy={y} r={radius} fill={color} />
                    <circle cx={x} cy={y} r={radius * 0.6} fill="#ffffff" />
                    <text
                        x={x}
                        y={y + 6}
                        textAnchor="middle"
                        fontFamily="system-ui, sans-serif"
                        fontSize="17"
                        fontWeight="800"
                        fill="#0f172a"
                    >
                        {number}
                    </text>
                </g>
            ))}
        </svg>
    );
}

export function DominoesCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#14532d" />
            <g transform="translate(28 34) scale(33)">
                <TileShape x={0} y={0} vertical={false} first={6} second={4} />
                <TileShape x={2} y={0} vertical={false} first={4} second={4} />
                <TileShape x={4} y={0} vertical={false} first={4} second={1} />
                <TileShape x={6} y={0} vertical={false} first={1} second={3} />
                <TileShape x={7} y={1} vertical first={3} second={5} />
            </g>
            <g transform="translate(46 96)">
                {(
                    [
                        [5, 2],
                        [6, 6],
                        [3, 0]
                    ] as const
                ).map(([first, second], at) => (
                    <svg key={at} x={at * 46} y={0} width="34" height="68" overflow="visible">
                        <StandingTile first={first} second={second} />
                    </svg>
                ))}
            </g>
        </svg>
    );
}
