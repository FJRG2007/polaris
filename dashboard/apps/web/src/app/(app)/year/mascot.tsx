/**
 * The character a year builds: a body in its type's colors, wearing what was
 * earned. Self-contained SVG - no classes carry its colors - so the share
 * picture can draw the same markup onto a canvas.
 */

import type { RecapAccessory, RecapArchetype } from "@polaris/core";

export const ARCHETYPE_COLORS: Record<RecapArchetype, readonly [string, string]> = {
    connector: ["#4f8cff", "#3fd0c9"],
    voice: ["#ff6fae", "#a06bff"],
    builder: ["#ff9a3c", "#ffd166"],
    finisher: ["#4cc38a", "#c7f464"],
    player: ["#8b5cf6", "#22d3ee"],
    explorer: ["#f4b740", "#ff6b6b"]
};

const INK = "#17122b";

/** One shape per type, so each is its own character and not a recolor. */
const BODIES: Record<RecapArchetype, string> = {
    connector: "M100 42c36 0 58 24 58 60s-22 62-58 62-58-26-58-62 22-60 58-60z",
    voice: "M100 40c44 0 62 34 56 70-5 34-24 54-56 54s-51-20-56-54c-6-36 12-70 56-70z",
    builder:
        "M70 46h60c18 0 28 12 28 30v60c0 18-10 28-28 28H70c-18 0-28-10-28-28V76c0-18 10-30 28-30z",
    finisher: "M100 40l52 30v64l-52 32-52-32V70z",
    player: "M60 60c12-18 68-18 80 0 16 22 26 58 18 84-6 20-26 24-38 8-8-10-32-10-40 0-12 16-32 12-38-8-8-26 2-62 18-84z",
    explorer: "M100 36l18 30 36 6-22 30 8 38-40-10-40 10 8-38-22-30 36-6z"
};

export function Mascot({
    archetype,
    accessories,
    label,
    size = 200
}: {
    archetype: RecapArchetype;
    accessories: readonly RecapAccessory[];
    label: string;
    size?: number;
}) {
    const [from, to] = ARCHETYPE_COLORS[archetype];
    const has = (item: RecapAccessory): boolean => accessories.includes(item);
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 200 200"
            width={size}
            height={size}
            role="img"
            aria-label={label}
        >
            <defs>
                <linearGradient id={`recap-body-${archetype}`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={from} />
                    <stop offset="1" stopColor={to} />
                </linearGradient>
                <radialGradient id={`recap-aura-${archetype}`}>
                    <stop offset="0.55" stopColor={to} stopOpacity="0.75" />
                    <stop offset="1" stopColor={to} stopOpacity="0" />
                </radialGradient>
            </defs>
            {has("aura") ? (
                <circle cx="100" cy="104" r="96" fill={`url(#recap-aura-${archetype})`} />
            ) : null}
            {has("antenna") ? (
                <g stroke="#ffffff" strokeWidth="5" strokeLinecap="round">
                    <path d="M100 48V18" />
                    <circle cx="100" cy="14" r="8" fill={from} />
                </g>
            ) : null}
            <path
                d={BODIES[archetype]}
                fill={`url(#recap-body-${archetype})`}
                stroke="#ffffff"
                strokeWidth="4"
            />
            <circle cx="80" cy="98" r="9" fill={INK} />
            <circle cx="120" cy="98" r="9" fill={INK} />
            <circle cx="83" cy="95" r="3" fill="#ffffff" />
            <circle cx="123" cy="95" r="3" fill="#ffffff" />
            <path
                d="M82 122q18 16 36 0"
                fill="none"
                stroke={INK}
                strokeWidth="6"
                strokeLinecap="round"
            />
            {has("glasses") ? (
                <g fill="none" stroke={INK} strokeWidth="4">
                    <circle cx="80" cy="98" r="17" />
                    <circle cx="120" cy="98" r="17" />
                    <path d="M97 98h6" />
                </g>
            ) : null}
            {has("cap") ? (
                <path
                    d="M60 70q6-34 42-34 34 0 38 30l26 6q4 8-6 8z"
                    fill={INK}
                    stroke="#ffffff"
                    strokeWidth="3"
                />
            ) : null}
            {has("headset") ? (
                <g>
                    <path
                        d="M44 100C42 40 158 40 156 100"
                        fill="none"
                        stroke={INK}
                        strokeWidth="9"
                    />
                    <rect
                        x="32"
                        y="90"
                        width="20"
                        height="36"
                        rx="9"
                        fill={INK}
                        stroke="#ffffff"
                        strokeWidth="3"
                    />
                    <rect
                        x="148"
                        y="90"
                        width="20"
                        height="36"
                        rx="9"
                        fill={INK}
                        stroke="#ffffff"
                        strokeWidth="3"
                    />
                </g>
            ) : null}
        </svg>
    );
}
