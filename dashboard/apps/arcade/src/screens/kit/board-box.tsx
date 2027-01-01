"use client";

/** The room for a board: everything left over, the board as large as fits in it. */

import { cn } from "@polaris/ui";
import { useFit } from "./layout";
import type { ReactNode } from "react";

export function BoardBox({
    ratio,
    uprightBelow,
    children
}: {
    ratio: number;
    /** A wide board is stood on its end in a room narrower than this, in px. */
    uprightBelow?: number;
    children: ReactNode | ((upright: boolean) => ReactNode);
}) {
    const [ref, size, upright] = useFit<HTMLDivElement>(ratio, uprightBelow);
    return (
        <div
            ref={ref}
            className={cn(
                "relative w-full min-w-0 flex-1 self-stretch",
                upright ? "min-h-[30rem]" : "min-h-64"
            )}
        >
            {/* Absolute, so the board never holds the room open at its old size */}
            <div className="absolute inset-0 flex items-center justify-center">
                <div
                    className="relative max-h-full max-w-full"
                    style={size ?? { width: `min(100%, ${70 * ratio}vh)`, aspectRatio: ratio }}
                >
                    {typeof children === "function" ? children(upright) : children}
                </div>
            </div>
        </div>
    );
}
