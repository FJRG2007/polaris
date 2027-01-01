"use client";

/**
 * When the New Year shows itself, and to whom. It follows the reader's clock:
 * a card for the countdown, the whole screen for the last minute and for the
 * greeting.
 *
 * It never gets in the way of work. Somebody on a call sees nothing until they
 * hang up; with a dialog open or a field being typed in, it stays a card in the
 * corner. The greeting is shown once a year per account: closing it, or letting
 * it go by, is remembered on the account.
 */

import * as core from "@polaris/core";
import { NewYearOverlay } from "./new-year-overlay";
import { useHeldCall } from "@/app/(app)/chat/call-hold";
import { useCallback, useEffect, useRef, useState } from "react";
import { seenNewYearAction } from "@/app/(app)/account/preferences/seasonal-actions";

/** How long the greeting stays before leaving by itself. */
export const GREETING_MS = 30_000;
/** The longest it sleeps before looking at the clock again. */
const SLEEP_MS = 30 * 60_000;
const SEEN_KEY = "polaris.newYearSeen";

function seenHere(): number {
    try {
        return Number(window.localStorage.getItem(SEEN_KEY)) || 0;
    } catch {
        return 0;
    }
}

/** Whether taking the screen now would cover something being worked on. */
function occupied(): boolean {
    if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return true;
    const at = document.activeElement;
    return (
        !!at &&
        (at.matches("input, textarea, select") ||
            at.closest('[contenteditable]:not([contenteditable="false"])') !== null)
    );
}

export function NewYearMomentLayer({
    design,
    seenYear,
    mutedPacks,
    calendar
}: {
    design: core.NewYearDesign;
    /** The last year this account was greeted for, 0 for never. */
    seenYear: number;
    /** The runs of sound packs this account turned off: New Year's is silent too. */
    mutedPacks: readonly string[];
    calendar: core.SeasonCalendar;
}) {
    const inCall = !!useHeldCall()?.session;
    const [now, setNow] = useState<Date | null>(null);
    // The last year greeted: the account's, or this device's if a save was lost.
    const [seen, setSeen] = useState(seenYear);
    const [skipped, setSkipped] = useState(0);
    // Once it has the screen it keeps it, whatever takes the focus after.
    const full = useRef("");

    useEffect(() => {
        setSeen((was) => Math.max(was, seenHere()));
        let timer = 0;
        const look = () => {
            window.clearTimeout(timer);
            const at = new Date();
            setNow(at);
            timer = window.setTimeout(
                look,
                core.newYearMoment(at)
                    ? 1000 - at.getMilliseconds()
                    : Math.min(SLEEP_MS, Math.max(1000, core.untilNewYearCountdown(at)))
            );
        };
        look();
        document.addEventListener("visibilitychange", look);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", look);
        };
    }, []);

    const moment = now ? core.newYearMoment(now) : null;
    const due =
        moment !== null &&
        !inCall &&
        moment.year > seen &&
        (moment.phase === "greeting" || moment.year !== skipped);

    const year = moment?.year ?? 0;
    const phase = moment?.phase;
    const chimes =
        moment?.phase === "greeting" || (moment?.remainingMs ?? 0) <= core.NEW_YEAR_CHIMES_MS;

    const dismiss = useCallback(() => {
        if (phase === "countdown") {
            setSkipped(year);
            return;
        }
        setSeen(year);
        try {
            window.localStorage.setItem(SEEN_KEY, String(year));
        } catch {
            // Storage refused: the account still remembers.
        }
        void seenNewYearAction(year).catch(() => undefined);
    }, [phase, year]);

    // The greeting leaves by itself, counted only while somebody can see it.
    const greeting = due && phase === "greeting";
    const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
    useEffect(() => {
        if (!greeting || !visible) return;
        const timer = window.setTimeout(dismiss, GREETING_MS);
        return () => window.clearTimeout(timer);
    }, [greeting, visible, dismiss]);

    if (!due || !moment) return null;

    const key = `${moment.phase}-${moment.year}`;
    if (chimes && full.current !== key && !occupied()) full.current = key;

    return (
        <NewYearOverlay
            moment={moment}
            design={design}
            compact={full.current !== key}
            sound={!mutedPacks.includes(core.packKey("newYear", now!, calendar))}
            onDismiss={dismiss}
        />
    );
}
