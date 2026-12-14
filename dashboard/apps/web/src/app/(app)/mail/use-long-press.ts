"use client";

/**
 * A finger held on a row, for picking it without a checkbox to aim at.
 *
 * Touch only. A mouse has the face to hover and a right click; a held finger is
 * the one gesture a phone has for "this one, and I am about to pick more", and
 * every mail app on one answers it the same way. A finger that moves is
 * scrolling the list, not holding a row, and calls it off.
 */

import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

/** How long a finger rests before it counts. Shorter than the system's own
 *  long press, so it is this that answers rather than a callout. */
export const LONG_PRESS_MS = 450;

/** How far a finger may drift and still be holding, in CSS pixels. */
const DRIFT_PX = 10;

/** How long after a picking hold lets go its own late context menu event is
 *  still the same hold, in milliseconds. */
const SETTLE_MS = 600;

export function isTouch(pointerType: string): boolean {
    return pointerType === "touch" || pointerType === "pen";
}

export function useLongPress(onLongPress: () => void): {
    readonly start: (event: ReactPointerEvent) => void;
    readonly move: (event: ReactPointerEvent) => void;
    readonly end: () => void;
    /** Whether the press that just ended was a long one - its click is not a tap. */
    readonly consumed: () => boolean;
    /** A finger is resting, or has just picked: a context menu event now is the
     *  browser's answer to the same hold. */
    readonly holding: () => boolean;
} {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const origin = useRef<{ x: number; y: number } | null>(null);
    const fired = useRef(false);
    const down = useRef(false);
    const released = useRef(0);
    const latest = useRef(onLongPress);
    latest.current = onLongPress;

    const end = useCallback(() => {
        if (down.current) released.current = performance.now();
        down.current = false;
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
        origin.current = null;
    }, []);

    useEffect(() => end, [end]);

    const start = useCallback(
        (event: ReactPointerEvent) => {
            end();
            fired.current = false;
            if (!isTouch(event.pointerType)) return;
            down.current = true;
            origin.current = { x: event.clientX, y: event.clientY };
            timer.current = setTimeout(() => {
                timer.current = null;
                fired.current = true;
                latest.current();
            }, LONG_PRESS_MS);
        },
        [end]
    );

    const move = useCallback(
        (event: ReactPointerEvent) => {
            const from = origin.current;
            if (!from) return;
            if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRIFT_PX) end();
        },
        [end]
    );

    const consumed = useCallback(() => {
        const was = fired.current;
        fired.current = false;
        return was;
    }, []);

    const holding = useCallback(
        () =>
            timer.current !== null ||
            (fired.current &&
                (down.current || performance.now() - released.current < SETTLE_MS)),
        []
    );

    return { start, move, end, consumed, holding };
}
