/**
 * The year, drawn: each digit a path of its own, lettered in one of the styles
 * the operator picks, so the artwork is the same on every device and needs no
 * font.
 */

import { useId } from "react";
import type * as core from "@polaris/core";

/** Each digit on a 100 by 160 field. */
const DIGITS = [
    "M50 10C22 10 14 40 14 80s8 70 36 70 36-30 36-70S78 10 50 10Z",
    "M26 38 56 10v140M26 150h60",
    "M18 44c0-22 14-34 33-34 20 0 33 13 33 34 0 18-10 30-26 46l-40 60h68",
    "M19 28c8-12 18-18 31-18 19 0 31 12 31 32s-13 32-35 34c24 1 39 14 39 36 0 23-15 38-36 38-14 0-26-7-34-20",
    "M66 150V10l-54 98h78",
    "M80 10H28l-6 66c10-8 19-11 30-11 20 0 34 17 34 41 0 27-16 44-38 44-13 0-24-5-32-14",
    "M74 16C44 24 14 60 14 106c0 26 15 44 36 44s36-17 36-42c0-24-14-40-34-40-17 0-32 11-37 28",
    "M14 10h72L38 150",
    "M50 10c-20 0-31 14-31 33s13 33 31 33 31-14 31-33-11-33-31-33Zm0 66c-21 0-35 16-35 37s15 37 35 37 35-15 35-37-14-37-35-37Z",
    "M85 64c-5 17-20 28-37 28-20 0-34-16-34-40 0-25 15-42 36-42s36 18 36 44c0 46-30 82-60 90"
] as const;

const ADVANCE = 128;

export function NewYearArt({
    value,
    design,
    label,
    className
}: {
    /** The digits to draw: a year, or the seconds left. */
    value: string;
    design: core.NewYearDesign;
    /** What it says to somebody who cannot see it. */
    label: string;
    className?: string;
}) {
    const gradient = useId();
    const width = value.length * ADVANCE - (ADVANCE - 100);
    const paint = `url(#${gradient})`;

    /** One pass of the pen over every digit. */
    const pass = (stroke: string, strokeWidth: number, extra?: React.SVGProps<SVGGElement>) => (
        <g
            fill="none"
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            {...extra}
        >
            {[...value].map((digit, index) => (
                <g key={index} transform={`translate(${index * ADVANCE} 0)`}>
                    <path d={DIGITS[Number(digit)]} />
                </g>
            ))}
        </g>
    );

    return (
        <svg
            role="img"
            aria-label={label}
            viewBox={`-24 -24 ${width + 48} 208`}
            className={className}
            data-style={design.style}
        >
            <defs>
                {/* In the drawing's own units: a straight stroke has no box to
                    measure a gradient by. */}
                <linearGradient
                    id={gradient}
                    gradientUnits="userSpaceOnUse"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="160"
                >
                    <stop offset="0" stopColor={design.primary} />
                    <stop offset="1" stopColor={design.secondary} />
                </linearGradient>
            </defs>
            {design.style === "marquee" ? (
                <>
                    {pass(paint, 28)}
                    {pass("#0b1022", 17)}
                    {pass("#fff7e0", 7, { strokeDasharray: "0 17", className: "new-year-bulbs" })}
                </>
            ) : design.style === "neon" ? (
                <>
                    {pass(paint, 30, { opacity: 0.16 })}
                    {pass(paint, 19, { opacity: 0.32 })}
                    {pass(paint, 10)}
                    {pass("#ffffff", 3)}
                </>
            ) : (
                <>
                    {pass(design.secondary, 24, { opacity: 0.35, transform: "translate(7 8)" })}
                    {pass(paint, 24)}
                    {pass("#ffffff", 4, { opacity: 0.75, transform: "translate(-3 -3)" })}
                </>
            )}
        </svg>
    );
}
