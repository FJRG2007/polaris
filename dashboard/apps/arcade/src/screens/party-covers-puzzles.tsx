/** The library covers of Twin cards, Mine scout, Sudoku and Backgammon. */

const CARDS = [0, 1, 2, 3, 4, 5, 6, 7];

export function MemoryCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#4a1d96" />
            {CARDS.map((card) => {
                const x = 40 + (card % 4) * 62;
                const y = 18 + Math.floor(card / 4) * 76;
                const up = card === 1 || card === 6;
                return (
                    <g key={card} transform={`translate(${x} ${y})`}>
                        <rect width="50" height="68" rx="8" fill={up ? "#f8fafc" : "#8b5cf6"} />
                        {up ? (
                            <>
                                <circle cx="25" cy="36" r="15" fill="#f97316" />
                                <path
                                    d="M12 30 L12 14 L22 24Z M38 30 L38 14 L28 24Z"
                                    fill="#f97316"
                                />
                                <circle cx="20" cy="34" r="2.5" fill="#0f172a" />
                                <circle cx="30" cy="34" r="2.5" fill="#0f172a" />
                            </>
                        ) : (
                            <path
                                d="M25 20 L29 30 L39 34 L29 38 L25 48 L21 38 L11 34 L21 30Z"
                                fill="#ede9fe"
                            />
                        )}
                    </g>
                );
            })}
        </svg>
    );
}

const FIELD = ["1-F-----", "1221----", " 01*----", " 0112---", "00  1221"];

export function MinesCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#134e4a" />
            {FIELD.flatMap((row, y) =>
                [...row].map((cell, x) => {
                    const open = cell !== "-" && cell !== "F";
                    return (
                        <g key={`${x}-${y}`} transform={`translate(${32 + x * 32} ${10 + y * 32})`}>
                            <rect
                                width="29"
                                height="29"
                                rx="5"
                                fill={open ? "#ecfdf5" : "#14b8a6"}
                            />
                            {cell === "F" && (
                                <path
                                    d="M11 6 V23 M11 7 L22 11 L11 16Z"
                                    stroke="#be123c"
                                    strokeWidth="2.5"
                                    fill="#be123c"
                                />
                            )}
                            {cell === "*" && <circle cx="14.5" cy="14.5" r="8" fill="#0f172a" />}
                            {(cell === "1" || cell === "2") && (
                                <text
                                    x="14.5"
                                    y="21"
                                    textAnchor="middle"
                                    fontFamily="system-ui, sans-serif"
                                    fontSize="18"
                                    fontWeight="800"
                                    fill={cell === "1" ? "#1d4ed8" : "#15803d"}
                                >
                                    {cell}
                                </text>
                            )}
                        </g>
                    );
                })
            )}
        </svg>
    );
}

const SUDOKU = ["53..7....", "6..195...", ".98....6.", "8...6...3", "4..8.3..1"];

export function SudokuCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#1e3a8a" />
            <rect x="70" y="0" width="180" height="180" fill="#f8fafc" />
            <rect x="130" y="60" width="60" height="60" fill="#bfdbfe" />
            {Array.from({ length: 10 }, (_, line) => (
                <path
                    key={line}
                    d={`M${70 + line * 20} 0V180M70 ${line * 20}H250`}
                    stroke="#1e293b"
                    strokeWidth={line % 3 ? 0.8 : 2.5}
                />
            ))}
            {SUDOKU.flatMap((row, y) =>
                [...row].map((cell, x) =>
                    cell === "." ? null : (
                        <text
                            key={`${x}-${y}`}
                            x={80 + x * 20}
                            y={55 + y * 20}
                            textAnchor="middle"
                            fontFamily="system-ui, sans-serif"
                            fontSize="14"
                            fontWeight="800"
                            fill={(x + y) % 4 ? "#0f172a" : "#2563eb"}
                        >
                            {cell}
                        </text>
                    )
                )
            )}
        </svg>
    );
}

export function BackgammonCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#713f12" />
            <rect x="12" y="10" width="296" height="160" rx="4" fill="#14532d" />
            <rect x="152" y="10" width="16" height="160" fill="#713f12" />
            {Array.from({ length: 12 }, (_, point) => {
                const x = 16 + point * 23 + (point >= 6 ? 14 : 0);
                const fill = point % 2 ? "#fbbf24" : "#9a3412";
                return (
                    <g key={point} fill={fill}>
                        <path d={`M${x} 10h22l-11 66Z`} />
                        <path d={`M${x} 170h22l-11-66Z`} />
                    </g>
                );
            })}
            {[
                [27, 20, "#fef3c7"],
                [27, 40, "#fef3c7"],
                [27, 60, "#fef3c7"],
                [119, 160, "#dc2626"],
                [119, 140, "#dc2626"],
                [280, 160, "#fef3c7"],
                [280, 20, "#dc2626"],
                [280, 40, "#dc2626"]
            ].map(([x, y, fill]) => (
                <circle
                    key={`${x}-${y}`}
                    cx={x}
                    cy={y}
                    r="10"
                    fill={String(fill)}
                    stroke="#1c1917"
                    strokeWidth="1.5"
                />
            ))}
            {[
                [190, -10],
                [224, 14]
            ].map(([x, turn]) => (
                <g key={x} transform={`translate(${x} 76) rotate(${turn} 14 14)`}>
                    <rect width="28" height="28" rx="6" fill="#ffffff" stroke="#0f172a" />
                    <circle cx="8" cy="8" r="3" fill="#0f172a" />
                    <circle cx="14" cy="14" r="3" fill="#0f172a" />
                    <circle cx="20" cy="20" r="3" fill="#0f172a" />
                </g>
            ))}
        </svg>
    );
}
