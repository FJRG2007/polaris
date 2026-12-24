/**
 * Reload this tab, but only at a moment when it costs nothing.
 *
 * Every automatic reload goes through here or checks `safeToReload` itself. A
 * tab that is in a call, recording, or holding unsaved work is never reloaded
 * from under the person: the reload waits, and happens when whatever held it
 * is released - or never, if they leave first.
 */

import { reloadNow, safeToReload } from "@/lib/reload-safety";

/** How often a held reload looks again. */
export const RELOAD_RECHECK_MS = 2_000;

export interface ReloadWhenSafe {
    /** Spends the reload budget; false means it is used up and nothing reloads. */
    readonly claim: () => boolean;
    /** The reload is being held back (a call, unsaved work). Called once. */
    readonly onHeld?: () => void;
    /** The reload is happening now. */
    readonly onReloading?: () => void;
    /** The budget refused; nothing will reload. */
    readonly onRefused?: () => void;
}

/** Start waiting for a safe moment. Returns the function that stops waiting. */
export function reloadWhenSafe(options: ReloadWhenSafe): () => void {
    let timer: ReturnType<typeof setInterval> | undefined;
    let announced = false;
    const stop = (): void => {
        if (timer) clearInterval(timer);
        timer = undefined;
    };
    const attempt = (): void => {
        if (!safeToReload()) {
            if (!announced) {
                announced = true;
                options.onHeld?.();
            }
            return;
        }
        stop();
        if (!options.claim()) {
            options.onRefused?.();
            return;
        }
        options.onReloading?.();
        reloadNow();
    };
    attempt();
    // Still waiting after the first look: keep looking until it can go.
    if (announced) timer = setInterval(attempt, RELOAD_RECHECK_MS);
    return stop;
}
