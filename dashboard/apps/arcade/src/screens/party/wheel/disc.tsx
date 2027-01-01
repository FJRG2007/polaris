"use client";

/**
 * The wheel itself: slices as wide as their weight, turned so the one the server
 * chose stops under the pointer, slowing as a real one does and ticking as each
 * edge goes by.
 */

import { playSound } from "../../kit/audio";
import { useEffect, useRef, useState } from "react";
import type { Spin } from "../../../lib/party/wheel/game";
import type { Segment } from "../../../lib/party/wheel/segments";

const COLORS = ["#dc2626", "#2563eb", "#15803d", "#a16207", "#7c3aed", "#be185d", "#0e7490"];
const R = 100;

/** Where each slice starts and ends, in degrees clockwise from the top. */
export function arcs(slices: readonly Segment[]): [number, number][] {
    const total = slices.reduce((sum, each) => sum + each.weight, 0);
    let at = 0;
    return slices.map((each) => {
        const from = at;
        at += (each.weight / total) * 360;
        return [from, at];
    });
}

/** The turn, from `angle` on, that leaves the chosen spot under the pointer. */
export function restingAt(angle: number, spin: Spin): number {
    const [from, to] = arcs(spin.slices)[spin.index]!;
    const spot = from + (to - from) * spin.offset;
    const ahead = (((360 - spot - angle) % 360) + 360) % 360;
    return angle + spin.turns * 360 + ahead;
}

function path(from: number, to: number): string {
    if (to - from >= 359.99) return `M0 ${-R}A${R} ${R} 0 1 1 0 ${R}A${R} ${R} 0 1 1 0 ${-R}Z`;
    const point = (degrees: number) => {
        const angle = (degrees * Math.PI) / 180;
        return `${(R * Math.sin(angle)).toFixed(2)} ${(-R * Math.cos(angle)).toFixed(2)}`;
    };
    const large = to - from > 180 ? 1 : 0;
    return `M0 0L${point(from)}A${R} ${R} 0 ${large} 1 ${point(to)}Z`;
}

export function Disc({
    slices,
    spin,
    spunMs,
    label,
    onRest
}: {
    slices: readonly Segment[];
    spin: Spin | null;
    /** How far into the spin it already was when the view arrived. */
    spunMs: number;
    label: string;
    onRest: (seq: number) => void;
}) {
    const [angle, setAngle] = useState(0);
    const held = useRef(0);
    const rest = useRef(onRest);
    rest.current = onRest;
    useEffect(() => {
        if (!spin) return;
        const from = held.current;
        const to = restingAt(from, spin);
        const land = () => {
            held.current = to;
            setAngle(to);
            rest.current(spin.seq);
        };
        const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        const left = spin.ms - spunMs;
        if (still || left <= 0 || !window.requestAnimationFrame) return land();
        const edges = arcs(spin.slices).map(([start]) => start);
        const under = (turned: number) => {
            const at = (((360 - turned) % 360) + 360) % 360;
            return edges.filter((edge) => edge <= at).length - 1;
        };
        const begun = performance.now();
        let last = under(from);
        let frame = requestAnimationFrame(function step(now) {
            const part = Math.min(1, (now - begun) / left);
            const turned = from + (to - from) * (1 - (1 - part) ** 4);
            const over = under(turned);
            if (over !== last) playSound("tick");
            last = over;
            held.current = turned;
            setAngle(turned);
            if (part < 1) frame = requestAnimationFrame(step);
            else land();
        });
        return () => cancelAnimationFrame(frame);
    }, [spin?.seq]);
    const spans = arcs(slices);
    return (
        <svg
            viewBox="-110 -118 220 228"
            role="img"
            aria-label={label}
            className="h-auto w-full"
            style={{ maxWidth: "min(100%, max(16rem, calc(100dvh - 18rem)))" }}
        >
            <g style={{ transform: `rotate(${angle}deg)` }}>
                {slices.map((slice, index) => {
                    const [from, to] = spans[index]!;
                    const middle = (from + to) / 2;
                    // The last must not match the first beside it
                    const color =
                        index === slices.length - 1 && index % COLORS.length === 0 && index
                            ? COLORS[3]
                            : COLORS[index % COLORS.length];
                    return (
                        <g key={index}>
                            <path d={path(from, to)} fill={color} stroke="#ffffff" />
                            {to - from > 5 && (
                                <text
                                    transform={`rotate(${middle - 90})`}
                                    x={R - 6}
                                    textAnchor="end"
                                    dominantBaseline="middle"
                                    fontSize={Math.min(11, Math.max(5, (to - from) / 3))}
                                    fill="#ffffff"
                                >
                                    {slice.label.length > 16
                                        ? `${slice.label.slice(0, 15)}...`
                                        : slice.label}
                                </text>
                            )}
                        </g>
                    );
                })}
            </g>
            <circle r="12" fill="#ffffff" />
            <path d="M-9 -116h18l-9 22z" fill="#facc15" stroke="#111827" />
        </svg>
    );
}
