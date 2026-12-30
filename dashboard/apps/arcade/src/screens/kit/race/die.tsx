"use client";

/** A six-sided die that tumbles when a new throw arrives. What it shows is
 *  decided elsewhere: the tumbling is only for the eyes. */

import { useEffect, useState } from "react";

const TUMBLE_MS = 80;
const TUMBLES = 6;

/** Where the pips of each face sit, in a 100x100 box. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = [
    [[50, 50]],
    [[28, 28], [72, 72]],
    [[28, 28], [50, 50], [72, 72]],
    [[28, 28], [72, 28], [28, 72], [72, 72]],
    [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
    [[28, 28], [72, 28], [28, 50], [72, 50], [28, 72], [72, 72]]
];

const still = () =>
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

export function Die({
    value,
    rollKey,
    label
}: {
    /** 1 to 6, or null before the first throw. */
    value: number | null;
    /** Changes with every throw, so the same face twice still tumbles. */
    rollKey: number;
    label: string;
}) {
    // How many faces are still to flash by before the thrown one stays
    const [left, setLeft] = useState(0);
    const [seen, setSeen] = useState(rollKey);
    if (seen !== rollKey) {
        setSeen(rollKey);
        setLeft(still() ? 0 : TUMBLES);
    }
    useEffect(() => {
        if (left <= 0) return;
        const timer = setTimeout(() => setLeft(left - 1), TUMBLE_MS);
        return () => clearTimeout(timer);
    }, [left]);
    const face = value === null ? null : left > 0 ? ((value + left * 5) % 6) + 1 : value;
    return (
        <svg
            viewBox="0 0 100 100"
            role="img"
            aria-label={label}
            data-face={value ?? undefined}
            className="h-12 w-12 shrink-0 drop-shadow"
            style={left > 0 ? { transform: `rotate(${left * 60}deg)` } : undefined}
        >
            <rect x="3" y="3" width="94" height="94" rx="20" fill="#f8fafc" stroke="#0f172a" strokeWidth="4" />
            {face === null ? (
                <text x="50" y="68" textAnchor="middle" fontSize="52" fontWeight="800" fill="#64748b">
                    ?
                </text>
            ) : (
                PIPS[face - 1]!.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="9" fill="#0f172a" />)
            )}
        </svg>
    );
}
