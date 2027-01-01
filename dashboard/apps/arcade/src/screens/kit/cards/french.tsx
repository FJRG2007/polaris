/**
 * The French deck of any card game: a face or a back, drawn as vectors so it
 * stays sharp at every size. A card is a number from 0 to 51, thirteen ranks
 * (ace first) of spades, hearts, diamonds and clubs in turn.
 */

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] as const;
export const SUIT_NAMES = ["spades", "hearts", "diamonds", "clubs"] as const;

/** Each suit in a 20x20 box. */
const SUITS = [
    "M10 1C6 6 1 8 1 12.5a4.500 4.5 0 0 0 7.6 3.2L7 19h6l-1.6-3.3A4.5 4.5 0 0 0 19 12.5C19 8 14 6 10 1Z",
    "M10 19C4 13 1 10 1 6.2A4.7 4.7 0 0 1 10 4a4.7 4.7 0 0 1 9 2.2C19 10 16 13 10 19Z",
    "M10 1 18 10 10 19 2 10Z",
    "M10 1a4.3 4.3 0 0 0-3.4 6.9A4.3 4.3 0 1 0 8.8 14L7 19h6l-1.800-5a4.3 4.3 0 1 0 2.200-6.100A4.3 4.3 0 0 0 10 1Z"
] as const;

export const rankLabel = (card: number): string => RANKS[card % 13]!;

export function Suit({ suit, x, y, size }: { suit: number; x: number; y: number; size: number }) {
    return (
        <path
            d={SUITS[suit]!}
            transform={`translate(${x} ${y}) scale(${size / 20})`}
            fill={suit === 1 || suit === 2 ? "#dc2626" : "#0f172a"}
        />
    );
}

export function FrenchFace({ card }: { card: number }) {
    const suit = Math.floor(card / 13);
    const color = suit === 1 || suit === 2 ? "#dc2626" : "#0f172a";
    return (
        <svg viewBox="0 0 50 70" aria-hidden className="block h-full w-full">
            <rect x="0.5" y="0.5" width="49" height="69" rx="5" fill="#ffffff" stroke="#64748b" />
            {/* Rank and suit along the top, which stays in sight when cards overlap */}
            <text x="4" y="16" fontSize="16" fontWeight="800" fill={color}>
                {rankLabel(card)}
            </text>
            <Suit suit={suit} x={32} y={3} size={14} />
            {card % 13 > 9 ? (
                <>
                    <rect x="9" y="25" width="32" height="39" rx="3" fill="#fde68a" stroke={color} />
                    <text x="25" y="52" textAnchor="middle" fontSize="22" fontWeight="800" fill={color}>
                        {rankLabel(card)}
                    </text>
                </>
            ) : (
                <Suit suit={suit} x={10} y={28} size={30} />
            )}
        </svg>
    );
}

export function FrenchBack() {
    return (
        <svg viewBox="0 0 50 70" aria-hidden className="block h-full w-full">
            <rect x="0.5" y="0.5" width="49" height="69" rx="5" fill="#ffffff" stroke="#64748b" />
            <rect x="4" y="4" width="42" height="62" rx="3" fill="#1e40af" />
            <path d="M25 12 39 35 25 58 11 35Z" fill="none" stroke="#bfdbfe" strokeWidth="2" />
            <circle cx="25" cy="35" r="6" fill="#bfdbfe" />
        </svg>
    );
}
