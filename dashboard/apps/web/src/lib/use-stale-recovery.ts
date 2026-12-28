"use client";

/**
 * What an error boundary does with a failure that looks like an old build.
 *
 * - "none": not that kind of failure; the boundary shows its usual card.
 * - "checking": asking the server which build it serves. Nothing is announced
 *   yet, because a chunk that failed to load is also what a dropped connection
 *   looks like.
 * - "transient": the same build is still served. A blip, shown as the ordinary
 *   failure with its Try again - never as an update.
 * - "held": a new build really is live, but reloading now would cost something
 *   (an open dialog, a field not saved, a transfer, media playing) or the
 *   reloads this tab may spend on it are used up. The card says so, and the
 *   page keeps asking, so it reloads by itself the moment nothing would be lost.
 * - "reloading": on its way to the new build; drafts are written down first
 *   (`reloadNow`) and put back on the page that replaces this one.
 */

import { useEffect, useState } from "react";
import { runningSkewed } from "@/lib/hard-navigation-guard";
import { fetchCurrentBuild, newBuildReady, servedBuild } from "@/lib/new-build";
import { reloadWhenSafe } from "@/lib/reload-when-safe";
import { claimStaleReload, decideStaleRecovery, staleBuildKind } from "@/lib/stale-build";

export type StaleRecovery = "none" | "checking" | "transient" | "held" | "reloading";

/** Reloads one tab may spend reaching the same build. A few cover a rollover,
 *  where a reload can still be answered by the container on its way out. */
const RELOAD_LIMIT = 3;

export function useStaleRecovery(
    error: { name?: string; message?: string } | null | undefined
): StaleRecovery {
    // A render that fails on a newer build's data is the update too: asked about
    // like a missing chunk. Never a server render's failure (it has a digest).
    const local = Boolean(error) && !(error as { digest?: string }).digest;
    const kind =
        staleBuildKind(error) ?? (local && (runningSkewed() || newBuildReady()) ? "chunk" : null);
    const [state, setState] = useState<StaleRecovery>(kind ? "checking" : "none");

    useEffect(() => {
        if (!kind) {
            setState("none");
            return;
        }
        setState("checking");
        let cancelled = false;
        let stopHolding: (() => void) | undefined;

        void fetchCurrentBuild().then((current) => {
            if (cancelled) return;
            if (decideStaleRecovery(kind, servedBuild(), current) === "transient") {
                setState("transient");
                return;
            }
            // An action id refused proves the move even when the stamp is unknown.
            const target = current ?? "action";
            // Refused is a budget spent or one that cannot be counted: the card
            // stays and nothing loops.
            stopHolding = reloadWhenSafe({
                claim: () => claimStaleReload(target, RELOAD_LIMIT),
                onHeld: () => setState("held"),
                onReloading: () => setState("reloading"),
                onRefused: () => setState("held")
            });
        });

        return () => {
            cancelled = true;
            stopHolding?.();
        };
    }, [kind, error]);

    return state;
}
