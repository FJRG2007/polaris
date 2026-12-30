/**
 * The Prism Rush cards, drawn here: a color field with its own mark, so color
 * is never the only sign, and the value in a hexagon gem.
 */

import { COLORS, DECK, type CardColor, type Face } from "../../../lib/party/shed/cards";

/** Ruby, sun, leaf, wave: the field and the ink of the value on white. */
export const CARD_COLORS = ["#be123c", "#b45309", "#15803d", "#1d4ed8"] as const;
export const COLOR_NAMES = ["ruby", "sun", "leaf", "wave"] as const;
const NIGHT = "#111827";

/** Each color's mark, centered on 0,0 in a box of 16. */
export function Mark({ color, fill }: { color: CardColor; fill: string }) {
    if (color === 0) return <path d="M0-8 7 0 0 8-7 0Z" fill={fill} />;
    if (color === 1) return <circle r="7" fill={fill} />;
    if (color === 2) return <path d="M0-8 8 7H-8Z" fill={fill} />;
    return (
        <path
            d="M-8-3q4-5 8 0t8 0M-8 5q4-5 8 0t8 0"
            stroke={fill}
            strokeWidth="3.5"
            fill="none"
            strokeLinecap="round"
        />
    );
}

/** A color's mark on its own, for a chooser or a line of text. */
export function ColorMark({ color, className }: { color: CardColor; className?: string }) {
    return (
        <svg viewBox="-10 -10 20 20" aria-hidden className={className}>
            <Mark color={color} fill="currentColor" />
        </svg>
    );
}

const HEXAGON = "M50 36 80 53V87L50 104 20 87V53Z";

/** The four colors as wedges of the gem. */
function Prism() {
    return (
        <g>
            <path d="M50 70V36L80 53V70Z" fill={CARD_COLORS[0]} />
            <path d="M50 70H80V87L50 104Z" fill={CARD_COLORS[1]} />
            <path d="M50 70V104L20 87V70Z" fill={CARD_COLORS[2]} />
            <path d="M50 70H20V53L50 36Z" fill={CARD_COLORS[3]} />
            <path d={HEXAGON} fill="none" stroke="#fff" strokeWidth="3" />
        </g>
    );
}

const short: Partial<Record<Face, string>> = { two: "+2", four: "+4" };

/** What a card shows in its gem, in `ink`. */
function Value({ face, ink }: { face: Face; ink: string }) {
    const line = {
        stroke: ink,
        strokeWidth: 6,
        fill: "none",
        strokeLinecap: "round",
        strokeLinejoin: "round"
    } as const;
    // A hop over the seat that misses its turn
    if (face === "skip")
        return (
            <g {...line}>
                <path d="M32 76q18-36 36 0" />
                <path d="M68 62v14H55" />
                <circle cx="50" cy="84" r="4" fill={ink} />
            </g>
        );
    // Two arrows, one each way
    if (face === "reverse")
        return (
            <g {...line}>
                <path d="M32 62h34M56 52l11 10-11 10" />
                <path d="M68 82H34M44 72 33 82l11 10" />
            </g>
        );
    return (
        <text
            x="50"
            y="71"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={short[face] ? 30 : 42}
            fontWeight="900"
            fill={ink}
        >
            {short[face] ?? face}
        </text>
    );
}

export function CardFace({ card }: { card: number }) {
    const { color, face } = DECK[card]!;
    const field = color === null ? NIGHT : CARD_COLORS[color];
    const wild = color === null;
    const corner = short[face] ?? (face === "wild" ? "★" : face === "skip" ? "↷" : face === "reverse" ? "⇄" : face);
    return (
        <svg viewBox="0 0 100 140" aria-hidden className="block w-full drop-shadow-md">
            <rect x="1" y="1" width="98" height="138" rx="10" fill="#f8fafc" />
            <rect x="6" y="6" width="88" height="128" rx="7" fill={field} />
            {wild ? <Prism /> : <path d={HEXAGON} fill="#f8fafc" />}
            {!wild && <Value face={face} ink={field} />}
            {face === "four" && (
                <g>
                    <circle cx="50" cy="70" r="17" fill={NIGHT} stroke="#fff" strokeWidth="2" />
                    <Value face={face} ink="#fff" />
                </g>
            )}
            {[false, true].map((flip) => (
                <g key={String(flip)} transform={flip ? "rotate(180 50 70)" : undefined}>
                    <text x="17" y="24" textAnchor="middle" fontSize="17" fontWeight="800" fill="#fff">
                        {corner}
                    </text>
                    {color !== null && (
                        <g transform="translate(17 36) scale(.8)">
                            <Mark color={color} fill="#fff" />
                        </g>
                    )}
                </g>
            ))}
        </svg>
    );
}

export function CardBack() {
    return (
        <svg viewBox="0 0 100 140" aria-hidden className="block w-full">
            <rect x="1" y="1" width="98" height="138" rx="10" fill="#f8fafc" />
            <rect x="6" y="6" width="88" height="128" rx="7" fill={NIGHT} />
            {COLORS.map((color, index) => (
                <g key={color} transform={`translate(50 ${40 + index * 20})`}>
                    <Mark color={color} fill={["#fb7185", "#fbbf24", "#4ade80", "#60a5fa"][color]!} />
                </g>
            ))}
        </svg>
    );
}
