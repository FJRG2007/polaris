/** One domino, drawn in a table's units: a half is one unit a side. */

export const DOMINO_COLORS = {
    bone: "#f8f5ec",
    edge: "#57534e",
    pip: "#1c1917",
    open: "#f59e0b"
} as const;

/** Where the pips of each value sit in a half, in thirds. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = [
    [],
    [[1, 1]],
    [
        [0, 0],
        [2, 2]
    ],
    [
        [0, 0],
        [1, 1],
        [2, 2]
    ],
    [
        [0, 0],
        [2, 0],
        [0, 2],
        [2, 2]
    ],
    [
        [0, 0],
        [2, 0],
        [1, 1],
        [0, 2],
        [2, 2]
    ],
    [
        [0, 0],
        [2, 0],
        [0, 1],
        [2, 1],
        [0, 2],
        [2, 2]
    ]
];

export function TileShape({
    x,
    y,
    vertical,
    first,
    second,
    open
}: {
    x: number;
    y: number;
    vertical: boolean;
    first: number;
    second: number;
    /** At an end of the chain, so ringed. */
    open?: boolean;
}) {
    const width = vertical ? 1 : 2;
    const height = vertical ? 2 : 1;
    return (
        <g transform={`translate(${x} ${y})`} data-values={`${first}-${second}`}>
            <rect
                x="0.03"
                y="0.03"
                width={width - 0.06}
                height={height - 0.06}
                rx="0.14"
                fill={DOMINO_COLORS.bone}
                stroke={open ? DOMINO_COLORS.open : DOMINO_COLORS.edge}
                strokeWidth={open ? 0.1 : 0.04}
            />
            <line
                x1={vertical ? 0.15 : 1}
                y1={vertical ? 1 : 0.15}
                x2={vertical ? 0.85 : 1}
                y2={vertical ? 1 : 0.85}
                stroke={DOMINO_COLORS.edge}
                strokeWidth="0.05"
            />
            {[first, second].map((value, half) =>
                PIPS[value]!.map(([column, row]) => (
                    <circle
                        key={`${half}-${column}-${row}`}
                        cx={(vertical ? 0 : half) + 0.25 + column * 0.25}
                        cy={(vertical ? half : 0) + 0.25 + row * 0.25}
                        r="0.09"
                        fill={DOMINO_COLORS.pip}
                    />
                ))
            )}
        </g>
    );
}

/** A tile on its own, standing, as held in a hand. */
export function StandingTile({
    first,
    second,
    className
}: {
    first: number;
    second: number;
    className?: string;
}) {
    return (
        <svg viewBox="0 0 1 2" aria-hidden className={className}>
            <TileShape x={0} y={0} vertical first={first} second={second} />
        </svg>
    );
}
