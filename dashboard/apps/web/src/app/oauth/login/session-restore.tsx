"use client";

/**
 * A browser back with an outdated rotating token, whose session is bound to a key
 * only this browser holds: a computer switched off before the newest token reached
 * the disk (BUG-0572). The key answers for it and the person goes on to where they
 * were, having typed nothing. When it cannot answer, the sign-in screen is next.
 */

import { useEffect } from "react";
import { Skeleton } from "@polaris/ui";
import { proveSession } from "@/lib/session-risk/client";

/** Long enough for a slow connection, short enough that nobody is left waiting. */
const GIVE_UP_MS = 10_000;

export function SessionRestore({ back }: { back: string }) {
    useEffect(() => {
        let settled = false;
        const go = (to: string) => {
            if (settled) return;
            settled = true;
            window.location.replace(to);
        };
        const signIn = `/oauth/login?fresh=2&redirect=${encodeURIComponent(back)}`;
        const timer = window.setTimeout(() => go(signIn), GIVE_UP_MS);
        proveSession()
            .then((result) => go(result.served ? back : signIn))
            .catch(() => go(signIn));
        return () => {
            settled = true;
            window.clearTimeout(timer);
        };
    }, [back]);
    return (
        <div aria-busy="true" className="flex flex-col gap-3">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
        </div>
    );
}
