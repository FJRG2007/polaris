"use client";

/**
 * Which of Polar's screens a phone is on: one of the lists, or a tab over
 * them. The tab is a step in the browser's history, so the system's back
 * gesture and button return to the list.
 */

import { PHONE_QUERY } from "@/components/use-phone";
import { useCallback, useEffect, useState } from "react";
import type { PhoneList } from "@/components/polar/phone/home";

const STEP = "polarPhoneTab";

export function usePhoneScreen() {
    const [list, setList] = useState<PhoneList>("feed");
    const [viewing, setViewing] = useState(false);
    const show = useCallback(() => {
        // Only a phone has a list to go back to.
        if (typeof window.matchMedia !== "function" || !window.matchMedia(PHONE_QUERY).matches) return;
        if (!window.history.state?.[STEP])
            window.history.pushState({ ...window.history.state, [STEP]: true }, "");
        setViewing(true);
    }, []);
    const back = useCallback(() => {
        if (window.history.state?.[STEP]) window.history.back();
        setViewing(false);
    }, []);
    useEffect(() => {
        const moved = () => setViewing(Boolean(window.history.state?.[STEP]));
        window.addEventListener("popstate", moved);
        return () => window.removeEventListener("popstate", moved);
    }, []);
    return { list, setList, viewing, show, back };
}

/** The time, read again when the next snooze ends. */
export function useWakingClock(ends: readonly (string | null)[]): number {
    const [, setTick] = useState(0);
    const now = Date.now();
    const next = Math.min(
        ...ends.flatMap((end) => (end && Date.parse(end) > now ? [Date.parse(end)] : []))
    );
    useEffect(() => {
        if (!Number.isFinite(next)) return;
        // Past what a timer can wait, it simply asks again.
        const timer = setTimeout(() => setTick((tick) => tick + 1), Math.min(next - Date.now() + 500, 2_000_000_000));
        return () => clearTimeout(timer);
    }, [next]);
    return now;
}
