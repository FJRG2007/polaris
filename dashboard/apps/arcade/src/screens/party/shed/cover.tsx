/** The cover of Prism Rush: four cards fanned over a night table. */

import { CardFace } from "./card-face";

/** A ruby 7, a sun reverse, a leaf +2 and a wild, as deck indexes. */
const SHOWN = [13, 46, 73, 100];

export function ShedCover() {
    return (
        <svg
            viewBox="0 0 320 180"
            aria-hidden
            preserveAspectRatio="xMidYMid slice"
            className="block aspect-video w-full border-b border-border"
        >
            <rect width="320" height="180" fill="#312e81" />
            <ellipse cx="160" cy="180" rx="190" ry="110" fill="#4c1d95" />
            {SHOWN.map((card, index) => (
                <g key={card} transform={`rotate(${(index - 1.5) * 14} 160 230)`}>
                    <svg x="128" y="42" width="64" height="90" viewBox="0 0 100 140">
                        <CardFace card={card} />
                    </svg>
                </g>
            ))}
        </svg>
    );
}
