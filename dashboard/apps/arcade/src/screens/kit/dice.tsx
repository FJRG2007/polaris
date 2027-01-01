"use client";

/**
 * The dice of any dice game: faces that tumble when a new throw arrives, and the
 * big button they make when it is time to throw. What a die shows is decided
 * elsewhere: the tumbling is only for the eyes.
 */

import { cn } from "@polaris/ui";
import { useEffect, useState } from "react";

const TUMBLE_MS = 80;
const TUMBLES = 7;

/** Where the pips of each face sit, in a 100x100 box. */
const PIPS: readonly (readonly (readonly [number, number])[])[] = [
    [[50, 46]],
    [[28, 24], [72, 68]],
    [[28, 24], [50, 46], [72, 68]],
    [[28, 24], [72, 24], [28, 68], [72, 68]],
    [[28, 24], [72, 24], [50, 46], [28, 68], [72, 68]],
    [[28, 24], [72, 24], [28, 46], [72, 46], [28, 68], [72, 68]]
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
            data-tumbling={left > 0 || undefined}
            className="h-16 w-16 shrink-0 drop-shadow-lg"
            // It hops as it turns, lower each time, and settles with a small bounce
            style={{
                transform:
                    left > 0
                        ? `translateY(${-(left % 2) * left * 3}px) rotate(${left * 55}deg) scale(${1 + (left % 2) * 0.12})`
                        : "none",
                transition: `transform ${TUMBLE_MS}ms ease-out`
            }}
        >
            {/* The side under the face gives it weight */}
            <rect x="3" y="8" width="94" height="90" rx="22" fill="#b6bfcc" />
            <rect x="3" y="2" width="94" height="88" rx="22" fill="#ffffff" stroke="#0f172a" strokeWidth="3" />
            {face === null ? (
                <text x="50" y="64" textAnchor="middle" fontSize="52" fontWeight="800" fill="#64748b">
                    ?
                </text>
            ) : (
                PIPS[face - 1]!.map(([x, y]) => (
                    <circle key={`${x}-${y}`} cx={x} cy={y} r="9.5" fill={face === 1 ? "#dc2626" : "#0f172a"} />
                ))
            )}
        </svg>
    );
}

export function DiceButton({
    faces,
    rollKey,
    ready,
    waiting,
    rollLabel,
    faceLabel,
    onRoll
}: {
    /** One entry a die, null before the first throw. */
    faces: readonly (number | null)[];
    rollKey: number;
    /** Whether pressing it throws now. */
    ready: boolean;
    /** A throw is due from somebody, so the button is the way to make it. */
    waiting: boolean;
    rollLabel: string;
    faceLabel: (value: number) => string;
    onRoll: () => void;
}) {
    const shown = faces.filter((face): face is number => face !== null);
    return (
        <button
            type="button"
            data-quiet
            data-cursor={ready || undefined}
            data-action={waiting ? "roll" : undefined}
            aria-label={ready || !shown.length ? rollLabel : shown.map(faceLabel).join(", ")}
            disabled={!ready}
            onClick={onRoll}
            className={cn(
                "flex min-h-24 min-w-32 shrink-0 touch-manipulation flex-col items-center justify-center gap-1 rounded-2xl border-2 px-4 py-2 outline-none transition-transform focus-visible:ring-4 focus-visible:ring-ring motion-reduce:transition-none",
                ready
                    ? "cursor-pointer border-primary bg-primary text-primary-foreground shadow-lg hover:scale-105 active:scale-95"
                    : "border-border bg-muted text-muted-foreground"
            )}
        >
            <span className="flex gap-2">
                {faces.map((face, index) => (
                    <Die
                        key={index}
                        // A throw that is due shows blank faces: the last one is told above
                        value={ready ? null : face}
                        rollKey={rollKey}
                        label={face === null ? rollLabel : faceLabel(face)}
                    />
                ))}
            </span>
            <span className={cn("text-sm font-bold", !ready && "invisible")}>{rollLabel}</span>
        </button>
    );
}
