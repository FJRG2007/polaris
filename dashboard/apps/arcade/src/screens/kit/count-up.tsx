"use client";

/** A number that counts up to where it now is, from what it was. */

import { useEffect, useState } from "react";

const DURATION_MS = 900;

export function CountUp({ value, from = 0 }: { value: number; from?: number }) {
    const [shown, setShown] = useState(value);
    useEffect(() => {
        // Where the preference cannot be read, the number is simply there
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== false) {
            setShown(value);
            return;
        }
        let frame = 0;
        let start: number | null = null;
        const step = (now: number) => {
            start ??= now;
            const done = Math.min(1, (now - start) / DURATION_MS);
            setShown(Math.round(from + (value - from) * done));
            if (done < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [value, from]);
    return <>{shown}</>;
}
