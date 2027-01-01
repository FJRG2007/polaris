/** The library covers of the real-time games, drawn in their own colors. */

import { MARSH_COLORS, POOL_COLORS, RIBBON_COLORS } from "./colors";
import type { LiveKind } from "../../lib/live/types";

const FRAME = "aspect-video w-full border-b border-border";

export function LiveCover({ live }: { live: LiveKind }) {
    if (live === "snake")
        return (
            <svg viewBox="0 0 320 180" className={FRAME} aria-hidden preserveAspectRatio="xMidYMid slice">
                <rect width="320" height="180" fill={RIBBON_COLORS.bed} />
                <g fill="none" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M28 136 H100 V64 H180 V110 H226" stroke={RIBBON_COLORS.ribbons[0]} />
                    <path d="M292 30 H236 V62" stroke={RIBBON_COLORS.ribbons[1]} />
                </g>
                {[
                    [226, 104],
                    [226, 118]
                ].map(([x, y]) => (
                    <g key={y}>
                        <circle cx={x} cy={y} r="5" fill={RIBBON_COLORS.eye} />
                        <circle cx={x! + 1} cy={y} r="2.5" fill={RIBBON_COLORS.ink} />
                    </g>
                ))}
                <circle cx="274" cy="110" r="12" fill={RIBBON_COLORS.seed} />
                <circle cx="60" cy="48" r="8" fill={RIBBON_COLORS.seed} />
            </svg>
        );
    if (live === "tidepool")
        return (
            <svg viewBox="0 0 320 180" className={FRAME} aria-hidden preserveAspectRatio="xMidYMid slice">
                <rect width="320" height="180" fill={POOL_COLORS.water} />
                {Array.from({ length: 40 }, (_, at) => (
                    <circle
                        key={at}
                        cx={(at * 83) % 312}
                        cy={(at * 47) % 172}
                        r="3"
                        fill={`hsl(${(at * 61) % 360} 90% 70%)`}
                    />
                ))}
                {[
                    [112, 92, 52, 190],
                    [228, 64, 30, 330],
                    [254, 134, 18, 90]
                ].map(([x, y, r, hue]) => (
                    <g key={x}>
                        <circle cx={x} cy={y} r={r} fill={`hsl(${hue} 70% 55%)`} />
                        {[-1, 1].map((side) => (
                            <g key={side}>
                                <circle cx={x! + side * r! * 0.3} cy={y! - r! * 0.2} r={r! * 0.17} fill={POOL_COLORS.name} />
                                <circle cx={x! + side * r! * 0.3} cy={y! - r! * 0.18} r={r! * 0.08} fill={POOL_COLORS.ink} />
                            </g>
                        ))}
                    </g>
                ))}
                <g stroke={POOL_COLORS.spine} strokeWidth="3">
                    {Array.from({ length: 12 }, (_, at) => (
                        <line
                            key={at}
                            x1="50"
                            y1="36"
                            x2={50 + Math.round(Math.cos((at * Math.PI) / 6) * 24)}
                            y2={36 + Math.round(Math.sin((at * Math.PI) / 6) * 24)}
                        />
                    ))}
                </g>
                <circle cx="50" cy="36" r="13" fill={POOL_COLORS.urchin} />
            </svg>
        );
    return (
        <svg viewBox="0 0 320 180" className={FRAME} aria-hidden preserveAspectRatio="xMidYMid slice">
            <rect width="320" height="180" fill={MARSH_COLORS.night} />
            <g fill={MARSH_COLORS.hedge}>
                <rect x="20" y="24" width="120" height="22" rx="11" />
                <rect x="180" y="24" width="120" height="22" rx="11" />
                <rect x="20" y="134" width="90" height="22" rx="11" />
                <rect x="210" y="134" width="90" height="22" rx="11" />
                <rect x="149" y="20" width="22" height="70" rx="11" />
            </g>
            {Array.from({ length: 9 }, (_, at) => (
                <circle key={at} cx={40 + at * 30} cy="112" r="4" fill={MARSH_COLORS.dew} />
            ))}
            <circle cx="96" cy="82" r="24" fill={MARSH_COLORS.fireflies[0]} opacity="0.3" />
            <ellipse cx="86" cy="72" rx="7" ry="12" fill={MARSH_COLORS.eye} />
            <ellipse cx="106" cy="72" rx="7" ry="12" fill={MARSH_COLORS.eye} />
            <circle cx="96" cy="82" r="12" fill={MARSH_COLORS.fireflies[0]} />
            {[
                [214, 86, 0],
                [262, 96, 3]
            ].map(([x, y, toad]) => (
                <g key={x}>
                    <circle cx={x} cy={y} r="20" fill={MARSH_COLORS.toads[toad!]} />
                    {[-1, 1].map((side) => (
                        <g key={side}>
                            <circle cx={x! + side * 10} cy={y! - 14} r="8" fill={MARSH_COLORS.eye} />
                            <circle cx={x! + side * 10} cy={y! - 14} r="3" fill={MARSH_COLORS.ink} />
                        </g>
                    ))}
                </g>
            ))}
        </svg>
    );
}
