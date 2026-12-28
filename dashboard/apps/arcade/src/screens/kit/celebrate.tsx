"use client";

/** Confetti over the whole screen. Placed by arithmetic, so it renders the same
 *  everywhere, and it never takes a press. */

import { clearWindowControls } from "@polaris/ui";

const COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#f472b6", "#a78bfa"];

export function Confetti({ pieces = 80 }: { pieces?: number }) {
    return (
        <div
            aria-hidden
            className={clearWindowControls("pointer-events-none fixed inset-0 z-[60] overflow-hidden")}
        >
            {Array.from({ length: pieces }, (_, index) => (
                <span
                    key={index}
                    className="kit-confetti absolute top-0 block rounded-sm"
                    style={
                        {
                            left: `${(index * 37) % 100}%`,
                            width: 6 + (index % 3) * 3,
                            height: 10 + (index % 4) * 3,
                            background: COLORS[index % COLORS.length],
                            animationDuration: `${2.2 + (index % 7) * 0.3}s`,
                            animationDelay: `${(index % 13) * 0.09}s`,
                            "--kit-drift": `${((index % 9) - 4) * 3}vw`
                        } as React.CSSProperties
                    }
                />
            ))}
        </div>
    );
}
