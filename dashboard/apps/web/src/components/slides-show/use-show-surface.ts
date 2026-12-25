"use client";

/**
 * What a slide show does whatever draws its slides: takes the whole screen,
 * ends when the screen is given back, keeps the controls and the pointer out of
 * the way until the mouse moves, and turns a swipe into a slide.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

/** How long the controls and the pointer stay after the mouse stops. */
const CONTROLS_FOR_MS = 2500;

/** How far a finger has to travel sideways for a swipe to turn the slide. */
const SWIPE_PX = 50;

export function useShowSurface(surface: HTMLElement | null, onLeave: () => void) {
    const [controls, setControls] = useState(true);
    const [full, setFull] = useState(false);
    /** Whether this browser lets a page go full screen at all - an iPhone does
     *  not - read after mount. Where it cannot, the show fills the window and
     *  no button offers what would do nothing. */
    const [canFull, setCanFull] = useState(false);
    const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const leave = useRef(onLeave);
    leave.current = onLeave;
    const windowed = useRef(false);

    const wake = useCallback(() => {
        setControls(true);
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => setControls(false), CONTROLS_FOR_MS);
    }, []);

    // The whole screen when the browser allows it. A refusal (an iframe, an
    // old browser) leaves the show filling the window, which still works.
    useEffect(() => {
        const one = surface;
        if (!one) return;
        one.focus();
        let entered = false;
        const changed = (): void => {
            const now = document.fullscreenElement === one;
            setFull(now);
            if (now) entered = true;
            // Leaving full screen - Escape, which the browser keeps for itself
            // while it is full screen - is leaving the show.
            else if (entered && !windowed.current) leave.current();
            if (!now) windowed.current = false;
        };
        document.addEventListener("fullscreenchange", changed);
        setCanFull(
            document.fullscreenEnabled === true && typeof one.requestFullscreen === "function"
        );
        one.requestFullscreen?.().catch(() => undefined);
        wake();
        return () => {
            document.removeEventListener("fullscreenchange", changed);
            if (hideTimer.current) clearTimeout(hideTimer.current);
            if (document.fullscreenElement === one)
                void document.exitFullscreen().catch(() => undefined);
        };
    }, [surface, wake]);

    const toggleFull = (): void => {
        if (!surface) return;
        if (document.fullscreenElement === surface) {
            windowed.current = true;
            void document.exitFullscreen().catch(() => {
                windowed.current = false;
            });
        } else void surface.requestFullscreen?.().catch(() => undefined);
    };

    return { controls, wake, full, canFull, toggleFull };
}

export function useSwipeTurn(next: () => void, previous: () => void) {
    const start = useRef<{ x: number; y: number } | null>(null);
    /** Set by a swipe that turned a slide, so a click some browsers send after
     *  it is not a second turn. */
    const swiped = useRef(false);
    return {
        swiped,
        onPointerDown: (event: PointerEvent): void => {
            swiped.current = false;
            if (event.pointerType === "touch")
                start.current = { x: event.clientX, y: event.clientY };
        },
        onPointerUp: (event: PointerEvent): void => {
            const from = start.current;
            start.current = null;
            if (!from) return;
            const dx = event.clientX - from.x;
            if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(event.clientY - from.y)) return;
            swiped.current = true;
            if (dx < 0) next();
            else previous();
        }
    };
}
