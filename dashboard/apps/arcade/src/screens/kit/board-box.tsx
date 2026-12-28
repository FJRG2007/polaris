"use client";

/** The room for a board: everything left over, the board as large as fits in it. */

import { useFit } from "./layout";

export function BoardBox({ ratio, children }: { ratio: number; children: React.ReactNode }) {
    const [ref, size] = useFit<HTMLDivElement>(ratio);
    return (
        <div ref={ref} className="relative min-h-64 w-full min-w-0 flex-1 self-stretch">
            {/* Absolute, so the board never holds the room open at its old size */}
            <div className="absolute inset-0 flex items-center justify-center">
                <div
                    className="relative max-h-full max-w-full"
                    style={size ?? { width: `min(100%, ${70 * ratio}vh)`, aspectRatio: ratio }}
                >
                    {children}
                </div>
            </div>
        </div>
    );
}
