"use client";

/**
 * The error boundaries' half of `server-restart.ts`: looks at the server with
 * backoff while the failure may be Polaris restarting, and reloads the page
 * once it answers.
 *
 * - "none": not that kind of failure, or the server answered and it is a real
 *   one; the boundary shows its usual card.
 * - "waiting": the server is not answering yet; the boundary shows the calm
 *   "updating / reconnecting" card.
 * - "reloading": the server is back; drafts are written down and the page reloads.
 *
 * The reload itself goes through `reloadWhenSafe`: a tab in a call, recording,
 * or holding unsaved work stays on "none" until that is released, then reloads
 * on its own without the person asking again.
 */

import { useEffect, useState } from "react";
import { fetchCurrentBuild, servedBuild } from "@/lib/new-build";
import { reloadWhenSafe } from "@/lib/reload-when-safe";
import { claimStaleReload, staleBuildKind } from "@/lib/stale-build";
import { retriedInVain } from "@/lib/network-retry";
import { updateInProgress } from "@/lib/update-in-progress";
import {
    decideRestart,
    RESTART_RELOAD_LIMIT,
    restartDelay,
    shouldWatchRestart
} from "@/lib/server-restart";

export type RestartRecovery = "none" | "waiting" | "reloading";

/**
 * When this tab started waiting. Module scope, so a retry that fails again and
 * mounts a fresh boundary keeps counting toward `RESTART_WAIT_MS` instead of
 * starting the wait over.
 */
let waitingSince: number | null = null;

export function useRestartRecovery(error: (Error & { digest?: string }) | null | undefined): {
    readonly state: RestartRecovery;
    readonly updating: boolean;
} {
    // An old build has its own recovery (`useStaleRecovery`).
    // The same failure came back from a retry: only loading the page again cures it.
    const stuck = retriedInVain(error);
    const watch =
        Boolean(error) &&
        !staleBuildKind(error) &&
        (stuck || shouldWatchRestart(error, updateInProgress()));
    const [state, setState] = useState<RestartRecovery>(watch ? "waiting" : "none");
    const [updating, setUpdating] = useState(false);

    useEffect(() => {
        if (!watch) {
            setState("none");
            return;
        }
        setState("waiting");
        // Read before the first look: the new server's answer clears the mark.
        const updatingAtStart = updateInProgress();
        setUpdating(updatingAtStart);
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopHolding: (() => void) | undefined;
        waitingSince ??= Date.now();
        const started = waitingSince;
        let sawDown = false;
        let attempt = 0;

        const look = async () => {
            const probe = await fetchCurrentBuild();
            if (cancelled) return;
            const now = updatingAtStart || updateInProgress();
            setUpdating(now);
            const verdict = decideRestart({
                probe,
                served: servedBuild(),
                sawDown,
                updating: now || stuck,
                elapsedMs: Date.now() - started
            });
            if (verdict === "wait") {
                sawDown = true;
                timer = setTimeout(() => void look(), restartDelay(attempt++));
                return;
            }
            waitingSince = null;
            if (verdict !== "reload") {
                setState("none");
                return;
            }
            // The server is back. A tab that is in a call, recording or holding
            // unsaved work is not reloaded for it: the card shows its usual
            // retry, and the reload happens by itself once nothing is held.
            stopHolding = reloadWhenSafe({
                claim: () => claimStaleReload(`restart:${probe ?? "same"}`, RESTART_RELOAD_LIMIT),
                onHeld: () => setState("none"),
                onReloading: () => setState("reloading"),
                onRefused: () => setState("none")
            });
        };
        void look();

        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            stopHolding?.();
        };
    }, [watch, stuck, error]);

    return { state, updating };
}
