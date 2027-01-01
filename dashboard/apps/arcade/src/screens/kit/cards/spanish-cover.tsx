"use client";

/** The cover of a Spanish deck game: a few of its cards fanned over a table. */

import { SpanishFace } from "./spanish";

export function SpanishCover({
    cards,
    table,
    cloth
}: {
    /** The cards shown, from left to right. */
    cards: readonly number[];
    table: string;
    cloth: string;
}) {
    const middle = (cards.length - 1) / 2;
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill={table} />
            <ellipse cx="160" cy="180" rx="190" ry="110" fill={cloth} />
            {cards.map((card, index) => (
                <g key={card} transform={`rotate(${(index - middle) * 12} 160 240)`}>
                    <svg x="128" y="40" width="64" height="90" viewBox="0 0 100 140">
                        <SpanishFace card={card} />
                    </svg>
                </g>
            ))}
        </svg>
    );
}
