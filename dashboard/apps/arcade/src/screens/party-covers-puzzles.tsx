/** The library covers of Twin cards and Mine scout. */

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
                                <path d="M12 30 L12 14 L22 24Z M38 30 L38 14 L28 24Z" fill="#f97316" />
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

const FIELD = [
    "1-F-----",
    "1221----",
    " 01*----",
    " 0112---",
    "00  1221"
];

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
                            <rect width="29" height="29" rx="5" fill={open ? "#ecfdf5" : "#14b8a6"} />
                            {cell === "F" && (
                                <path d="M11 6 V23 M11 7 L22 11 L11 16Z" stroke="#be123c" strokeWidth="2.5" fill="#be123c" />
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
