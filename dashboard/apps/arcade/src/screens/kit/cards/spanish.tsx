"use client";

/**
 * The Spanish deck drawn here: the four suits, their number cards and three
 * figures. Any game with this deck shows its cards with these, sized by
 * whatever holds them.
 */

import { useArcadeT } from "../../i18n";
import * as deck from "../../../lib/party/cards/spanish";

export const SUIT_COLORS = ["#b45309", "#b91c1c", "#1d4ed8", "#15803d"] as const;

const INK = "#1f2937";
const PAPER = "#fdf8ec";

/** One suit's sign, centered on 0,0 and about 24 units tall. */
function Sign({ suit }: { suit: number }) {
    if (suit === 0)
        return (
            <g stroke="#92400e" strokeWidth="1.2">
                <circle r="11" fill="#f59e0b" />
                <circle r="7.5" fill="#fde68a" />
                <path d="M0-5 1.6-1.6 5 0 1.6 1.6 0 5-1.6 1.6-5 0-1.6-1.6Z" fill="#b45309" />
            </g>
        );
    if (suit === 1)
        return (
            <g stroke="#7f1d1d" strokeWidth="1.2" strokeLinejoin="round">
                <path d="M-9-11H9C9-2 5 1.500 2 2.500V7L7 10V12H-7V10L-2 7V2.500C-5 1.500-9-2-9-11Z" fill="#dc2626" />
                <path d="M-8-7H8" stroke="#fbbf24" strokeWidth="2.4" />
            </g>
        );
    if (suit === 2)
        return (
            <g stroke="#1e3a8a" strokeWidth="1.200" strokeLinejoin="round">
                <path d="M0-13 3-9V4H-3V-9Z" fill="#bfdbfe" />
                <path d="M-8 4H8V7H-8Z" fill="#f59e0b" />
                <path d="M-1.800 7H1.800V11H-1.800Z" fill="#1d4ed8" />
                <circle cy="12" r="2" fill="#f59e0b" />
            </g>
        );
    return (
        <g stroke="#14532d" strokeWidth="1.2" strokeLinejoin="round">
            <path d="M-2.500 13C-3 4-7-3-6-8-5-13 5-13 6-8 7-3 3 4 2.500 13Z" fill="#a16207" />
            <path d="M-6-6-11-9-7-2ZM6-4 11-6 7 1Z" fill="#22c55e" />
            <circle cx="-1" cy="-6" r="1.6" fill="#713f12" />
            <circle cx="2" cy="1" r="1.3" fill="#713f12" />
        </g>
    );
}

export function SuitMark({ suit, className }: { suit: number; className?: string }) {
    return (
        <svg viewBox="-14 -15 28 30" aria-hidden className={className}>
            <Sign suit={suit} />
        </svg>
    );
}

/** Where the signs of each number card sit. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = [
    [[50, 70]],
    [[50, 42], [50, 98]],
    [[50, 36], [50, 70], [50, 104]],
    [[32, 44], [68, 44], [32, 96], [68, 96]],
    [[32, 40], [68, 40], [50, 70], [32, 100], [68, 100]],
    [[32, 38], [68, 38], [32, 70], [68, 70], [32, 102], [68, 102]],
    [[32, 36], [68, 36], [50, 53], [32, 70], [68, 70], [32, 104], [68, 104]]
];

/** A page standing, a horse and rider, a crowned king, in the suit's color. */
function Figure({ rank, color }: { rank: number; color: string }) {
    const skin = "#f3c99f";
    if (rank === 11)
        return (
            <g stroke={INK} strokeWidth="1.3" strokeLinejoin="round">
                <path d="M22 108 24 82 34 74 62 74 68 54 78 50 86 66 78 70 72 66 72 92 66 112H60L60 94 40 94 36 112H30L32 92Z" fill="#a8764a" />
                <path d="M68 54 66 46 73 51Z" fill="#7c4a25" />
                <circle cx="76" cy="57" r="1.500" fill={INK} />
                <path d="M40 76 42 52 56 52 58 76Z" fill={color} />
                <circle cx="49" cy="43" r="8" fill={skin} />
                <path d="M39 40C40 28 58 28 59 40Z" fill={color} />
            </g>
        );
    const king = rank === 12;
    return (
        <g stroke={INK} strokeWidth="1.3" strokeLinejoin="round">
            <path d={king ? "M26 112 36 62 64 62 74 112Z" : "M36 90 38 60 62 60 64 90Z"} fill={color} />
            {!king && <path d="M40 90 39 114H47L49 92 51 92 53 114H61L60 90Z" fill="#475569" />}
            <path d="M50 62V112" stroke="#fbbf24" strokeWidth="3" />
            <circle cx="50" cy="48" r="11" fill={skin} />
            <circle cx="46" cy="47" r="1.200" fill={INK} stroke="none" />
            <circle cx="54" cy="47" r="1.200" fill={INK} stroke="none" />
            {king ? (
                <>
                    <path d="M39 51C40 68 60 68 61 51 55 57 45 57 39 51Z" fill="#e5e7eb" />
                    <path d="M37 40 36 22 43 30 50 20 57 30 64 22 63 40Z" fill="#fbbf24" />
                </>
            ) : (
                <>
                    <path d="M38 43C36 28 64 28 62 43Z" fill="#475569" />
                    <path d="M60 33 70 24 66 38Z" fill={color} />
                </>
            )}
        </g>
    );
}

/** The face of one card of the deck. */
export function SpanishFace({ card }: { card: number }) {
    const joker = deck.isJoker(card);
    const suit = joker ? 0 : deck.suitOf(card);
    const rank = joker ? 0 : deck.rankOf(card);
    const color = joker ? "#7c3aed" : SUIT_COLORS[suit]!;
    const index = joker ? "★" : String(rank);
    return (
        <svg viewBox="0 0 100 140" aria-hidden className="block h-auto w-full">
            <rect x="1" y="1" width="98" height="138" rx="9" fill={PAPER} stroke={INK} strokeWidth="1.500" />
            <rect x="7" y="7" width="86" height="126" rx="5" fill="none" stroke={color} strokeWidth="1.500" />
            {joker ? (
                <g stroke={INK} strokeWidth="1.3" strokeLinejoin="round">
                    <path d="M28 96 20 52 40 72 50 40 60 72 80 52 72 96Z" fill={color} />
                    <path d="M28 96H72V108H28Z" fill="#fbbf24" />
                    {[[20, 50], [50, 37], [80, 50]].map(([x, y]) => (
                        <circle key={x} cx={x} cy={y} r="4.500" fill="#fbbf24" />
                    ))}
                </g>
            ) : rank >= 10 ? (
                <>
                    <Figure rank={rank} color={color} />
                    <g transform="translate(78 24) scale(.85)">
                        <Sign suit={suit} />
                    </g>
                </>
            ) : (
                (PIPS[rank - 1] ?? []).map(([x, y]) => (
                    <g
                        key={`${x}-${y}`}
                        transform={`translate(${x} ${y}) scale(${rank === 1 ? 2.6 : 1.05})`}
                    >
                        <Sign suit={suit} />
                    </g>
                ))
            )}
            {/* 8 and 9 are only in the longer deck, and are not drawn pip by pip */}
            {(rank === 8 || rank === 9) && (
                <>
                    <g transform="translate(50 56) scale(1.8)">
                        <Sign suit={suit} />
                    </g>
                    <text x="50" y="112" textAnchor="middle" fontSize="34" fontWeight="800" fill={color}>
                        {rank}
                    </text>
                </>
            )}
            {[false, true].map((turned) => (
                <text
                    key={String(turned)}
                    x="17"
                    y="23"
                    textAnchor="middle"
                    fontSize="15"
                    fontWeight="800"
                    fill={color}
                    transform={turned ? "rotate(180 50 70)" : undefined}
                >
                    {index}
                </text>
            ))}
        </svg>
    );
}

export function SpanishBack() {
    return (
        <svg viewBox="0 0 100 140" aria-hidden className="block h-auto w-full">
            <rect x="1" y="1" width="98" height="138" rx="9" fill="#7f1d1d" stroke="#fdf8ec" strokeWidth="2" />
            <path
                d="M10 10 90 130M90 10 10 130M50 10 90 70 50 130 10 70Z"
                fill="none"
                stroke="#fbbf24"
                strokeWidth="2"
            />
            <circle cx="50" cy="70" r="16" fill="#fbbf24" />
            <circle cx="50" cy="70" r="9" fill="#7f1d1d" />
        </svg>
    );
}

/** What a card is called, for a screen reader and a title. */
export function useSpanishName() {
    const t = useArcadeT();
    return (card: number) => {
        if (deck.isJoker(card)) return t("party.spanish.joker");
        const rank = deck.rankOf(card);
        return t("party.spanish.card", {
            rank: rank === 1 || rank >= 10 ? t(`party.spanish.ranks.${rank}` as never) : rank,
            suit: t(`party.spanish.suits.${deck.SPANISH_SUITS[deck.suitOf(card)]}` as never)
        });
    };
}
