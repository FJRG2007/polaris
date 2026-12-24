"use client";

/**
 * Keeps the session proven (lib/session-risk/client): on load, every few
 * minutes while the page is open, and when a hidden tab comes back. A session
 * the server ends during a proof goes to the sign-in page with the reason; one
 * whose key, rotor or DBSC cookie was gone is unbound and enrolls a new key
 * within the same proof round, never a redirect or a reload (BUG-0387).
 * Renders nothing.
 */

import { useEffect } from "react";
import { ROTOR_INTERVAL_MS } from "@polaris/core";
import { proveSession } from "@/lib/session-risk/client";
import { safeToReload } from "@/lib/reload-safety";

/** A tab coming back proves again only if the last proof is older than this. */
const RETURN_GAP_MS = 60_000;

export function SessionRiskKeeper() {
    useEffect(() => {
        let stopped = false;
        let running = false;
        let last = 0;
        const run = async () => {
            if (running || stopped) return;
            running = true;
            try {
                const result = await proveSession();
                last = Date.now();
                if (result.ended && !stopped) window.location.assign("/oauth/login?compromised=1");
                // Not from under a call or unsaved work: the next round asks again.
                else if (result.askAgain && !stopped && safeToReload()) window.location.reload();
            } catch {
                // A network blip: the next round tries again well inside the proof's life.
            } finally {
                running = false;
            }
        };
        void run();
        const timer = window.setInterval(() => void run(), ROTOR_INTERVAL_MS);
        const onVisible = () => {
            if (document.visibilityState === "visible" && Date.now() - last > RETURN_GAP_MS)
                void run();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            stopped = true;
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, []);
    return null;
}
