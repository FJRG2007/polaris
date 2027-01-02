"use client";

import { PolarChat } from "@/components/polar/polar-panel";

/** One chat of its own, so the bar comes back to its last task. */
export function PolarBarChat() {
    return (
        <div className="flex h-dvh min-h-0 overflow-hidden bg-card">
            <PolarChat fullPage bar chatScope="computer" />
        </div>
    );
}
