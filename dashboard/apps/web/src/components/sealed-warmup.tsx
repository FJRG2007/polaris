"use client";

import { useEffect } from "react";

/** Long enough that preparing sealed conversations never competes with the page's first paint. */
const AFTER_LOAD_MS = 2_000;

/** Draws nothing: has this device ready for every sealed conversation (`sealed-warmup.ts`). */
export function SealedWarmup({ userId }: { userId: string }) {
    useEffect(() => {
        let stop: (() => void) | null = null;
        let gone = false;
        const timer = setTimeout(() => {
            void import("@/lib/chat/e2ee/sealed-warmup").then((warmup) => {
                if (!gone) stop = warmup.watchSealedWarmup(userId);
            });
        }, AFTER_LOAD_MS);
        return () => {
            gone = true;
            clearTimeout(timer);
            stop?.();
        };
    }, [userId]);
    return null;
}
