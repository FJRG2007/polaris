"use client";

import { useEffect, useState } from "react";

/** How long something may take before the screen says it is waiting. */
export const PLACEHOLDER_DELAY_MS = 300;

/** True once `pending` has held for `delay`; false as soon as it stops. */
export function useAfter(pending: boolean, delay: number = PLACEHOLDER_DELAY_MS): boolean {
    const [due, setDue] = useState(false);
    useEffect(() => {
        if (!pending) return;
        const timer = setTimeout(() => setDue(true), delay);
        return () => {
            clearTimeout(timer);
            setDue(false);
        };
    }, [pending, delay]);
    return pending && due;
}
