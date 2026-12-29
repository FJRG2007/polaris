/**
 * The library covers of the board classics, each a 16:9 scene drawn with the
 * pieces its own board uses.
 */

import * as palette from "./kit/palette";
import { Disc } from "./party/board/reversi-art";
import { Stone } from "./party/board/gomoku-art";
import { Man } from "./party/board/checkers-art";

function Scene({
    id,
    from,
    to,
    children
}: {
    id: string;
    from: string;
    to: string;
    children: React.ReactNode;
}) {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={from} />
                    <stop offset="1" stopColor={to} />
                </linearGradient>
            </defs>
            <rect width="320" height="180" fill={`url(#${id})`} />
            {children}
        </svg>
    );
}

export function GomokuCover() {
    const { wood, line } = palette.GOMOKU_COLORS;
    const stones = [
        [3, 3, 0],
        [4, 2, 0],
        [5, 1, 0],
        [2, 4, 0],
        [6, 0, 0],
        [3, 2, 1],
        [4, 3, 1],
        [4, 4, 1],
        [2, 2, 1]
    ] as const;
    return (
        <Scene id="gomoku-cover" from={wood[0]} to={wood[1]}>
            <g stroke={line} strokeWidth="1.5" opacity="0.8">
                {Array.from({ length: 11 }, (_, index) => (
                    <path key={index} d={`M${10 + index * 30} 0V180`} />
                ))}
                {Array.from({ length: 6 }, (_, index) => (
                    <path key={index} d={`M0 ${15 + index * 30}H320`} />
                ))}
            </g>
            {stones.map(([column, row, seat]) => (
                <g
                    key={`${column}-${row}`}
                    transform={`translate(${70 + column * 30} ${15 + row * 30}) scale(.3)`}
                >
                    <Stone seat={seat} x={0} y={0} />
                </g>
            ))}
            <path d="M130 135L250 15" stroke="#ffffff" strokeWidth="4" strokeLinecap="round" opacity="0.85" />
        </Scene>
    );
}

export function ReversiCover() {
    const { felt, line } = palette.REVERSI_COLORS;
    const rows = ["..01..", ".0001.", "10101.", "..11.."];
    return (
        <Scene id="reversi-cover" from={felt} to="#052e16">
            <g stroke={line} strokeWidth="2">
                {Array.from({ length: 7 }, (_, index) => (
                    <path key={index} d={`M${55 + index * 35} 20V160`} />
                ))}
                {Array.from({ length: 5 }, (_, index) => (
                    <path key={index} d={`M55 ${20 + index * 35}H265`} />
                ))}
            </g>
            {rows.flatMap((row, y) =>
                [...row].map(
                    (seat, x) =>
                        seat !== "." && (
                            <g
                                key={`${x}-${y}`}
                                transform={`translate(${72.5 + x * 35} ${37.5 + y * 35}) scale(.36)`}
                            >
                                <Disc seat={seat === "0" ? 0 : 1} x={0} y={0} />
                            </g>
                        )
                )
            )}
        </Scene>
    );
}

export function CheckersCover() {
    const { light, dark } = palette.CHECKERS_COLORS;
    const men = [
        [1, 0, 1, false],
        [3, 0, 1, false],
        [6, 1, 1, false],
        [3, 2, 1, false],
        [2, 3, 0, false],
        [5, 2, 0, true],
        [1, 4, 0, false],
        [6, 3, 0, false]
    ] as const;
    return (
        <Scene id="checkers-cover" from="#1f2937" to="#0f172a">
            <rect x="40" y="2" width="240" height="176" fill={light} />
            {Array.from({ length: 48 }, (_, cell) => {
                const column = cell % 8;
                const row = Math.floor(cell / 8);
                return (
                    (column + row) % 2 === 1 && (
                        <rect key={cell} x={40 + column * 30} y={2 + row * 29.3} width="30" height="29.4" fill={dark} />
                    )
                );
            })}
            {men.map(([column, row, seat, king]) => (
                <g
                    key={`${column}-${row}`}
                    transform={`translate(${55 + column * 30} ${16.6 + row * 29.3}) scale(.31)`}
                >
                    <Man seat={seat} x={0} y={0} king={king} />
                </g>
            ))}
        </Scene>
    );
}

export function DotsCover() {
    const { paper, dot, seats } = palette.DOTS_COLORS;
    const at = (column: number, row: number) => `${85 + column * 50} ${15 + row * 50}`;
    return (
        <Scene id="dots-cover" from={paper} to="#020617">
            <rect x="89" y="19" width="42" height="42" rx="6" fill={seats[0]} />
            <rect x="139" y="69" width="42" height="42" rx="6" fill={seats[1]} />
            <rect x="139" y="19" width="42" height="42" rx="6" fill={seats[0]} />
            <g strokeWidth="6" strokeLinecap="round" fill="none">
                <path d={`M${at(0, 0)}L${at(2, 0)}L${at(2, 2)}`} stroke={seats[0]} />
                <path d={`M${at(0, 0)}L${at(0, 1)}L${at(1, 1)}L${at(1, 2)}L${at(2, 2)}`} stroke={seats[1]} />
                <path d={`M${at(1, 0)}L${at(1, 1)}L${at(2, 1)}`} stroke={seats[0]} />
                <path d={`M${at(2, 3)}L${at(3, 3)}M${at(3, 1)}L${at(3, 2)}`} stroke={seats[1]} />
            </g>
            {Array.from({ length: 16 }, (_, index) => (
                <circle
                    key={index}
                    cx={85 + (index % 4) * 50}
                    cy={15 + Math.floor(index / 4) * 50}
                    r="6"
                    fill={dot}
                />
            ))}
        </Scene>
    );
}

export function MancalaCover() {
    const { wood, pit, stones } = palette.MANCALA_COLORS;
    const counts = [4, 3, 5, 2, 4, 6, 3, 4];
    return (
        <Scene id="mancala-cover" from="#431407" to="#1c1917">
            <rect x="14" y="30" width="292" height="120" rx="40" fill={wood[0]} />
            <rect x="24" y="44" width="34" height="92" rx="17" fill={pit} />
            <rect x="262" y="44" width="34" height="92" rx="17" fill={pit} />
            {counts.map((count, index) => {
                const x = 88 + (index % 4) * 48;
                const y = index < 4 ? 66 : 114;
                return (
                    <g key={index}>
                        <circle cx={x} cy={y} r="20" fill={pit} />
                        {Array.from({ length: count }, (_, stone) => (
                            <circle
                                key={stone}
                                cx={x + Math.cos(stone * 2.4) * 4.6 * Math.sqrt(stone)}
                                cy={y + Math.sin(stone * 2.4) * 4.6 * Math.sqrt(stone)}
                                r="5"
                                fill={stones[(index + stone) % stones.length]}
                            />
                        ))}
                    </g>
                );
            })}
            {Array.from({ length: 9 }, (_, stone) => (
                <circle
                    key={stone}
                    cx={279 + Math.cos(stone * 2.4) * 3 * Math.sqrt(stone)}
                    cy={90 + Math.sin(stone * 2.4) * 11 * Math.sqrt(stone)}
                    r="5"
                    fill={stones[stone % stones.length]}
                />
            ))}
        </Scene>
    );
}
