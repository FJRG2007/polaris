"use client";

/**
 * A game on screen keeps its keys. Ctrl+W, Ctrl+R and Ctrl+M are a crouch with
 * a step, a crouch with a reload, and the like, and closed, reloaded or hid the
 * window under the player while the game went on playing out of sight. The
 * desktop app lets go of its own shortcuts while this is mounted; a browser keeps
 * Ctrl+W and Ctrl+Shift+W for itself, so it asks before the tab closes instead.
 * Leaving through the game's own way out goes by the router, which does not ask.
 */

import { useEffect } from "react";

interface DesktopKeys {
    holdGameKeys?(playing: boolean): Promise<boolean>;
}

const desktop = (): DesktopKeys | undefined =>
    (globalThis as { polarisDesktop?: DesktopKeys }).polarisDesktop;

export function useGameKeys(): void {
    useEffect(() => {
        const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", leaving);
        void desktop()
            ?.holdGameKeys?.(true)
            ?.catch(() => false);
        return () => {
            window.removeEventListener("beforeunload", leaving);
            void desktop()
                ?.holdGameKeys?.(false)
                ?.catch(() => false);
        };
    }, []);
}
