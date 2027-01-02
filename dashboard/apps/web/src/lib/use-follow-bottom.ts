"use client";

/**
 * Keep a scrolling region on its newest content - a log still streaming, a
 * conversation still being polled - without taking the scrollbar away from
 * whoever is reading with it.
 *
 * The rule every console follows: new output goes to the bottom while the reader
 * is at the bottom, and stops moving the moment they scroll up to read something
 * that has already gone past. Scrolling back down is what turns following on
 * again, so nothing has to be switched off and on by hand - the position of the
 * scrollbar is the setting.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { belowView, handScroll, leftTheEnd, scrollPlace, type ScrollPlace } from "@/lib/scroll-end";

/**
 * How close to the end still counts as reading the live end. A line of slack, so
 * a fractional scroll position or a row that grew by a pixel is not mistaken for
 * somebody having scrolled away.
 */
const AT_BOTTOM = 24;

export interface FollowBottom<T extends HTMLElement> {
    /** Goes on the scrolling element itself. */
    ref: RefObject<T | null>;
    /** Bind to that element's `onScroll`: it is what notices the reader moving. */
    onScroll: () => void;
    /** Put the newest content back on screen and follow it again - for a region
     *  that swapped to different content entirely, where the position somebody
     *  held in the last one means nothing. */
    stick: () => void;
}

/**
 * @param content Whatever changing value means "there is new output" - the log
 *                text, the number of messages. Following happens when it changes.
 * @param enabled Off for a region that should never move on its own.
 */
export function useFollowBottom<T extends HTMLElement>(content: unknown, enabled = true): FollowBottom<T> {
    const ref = useRef<T>(null);
    const following = useRef(true);
    // A pointer held on the region itself - which is where a press on its
    // scrollbar lands - means somebody has the thumb. Nothing moves under them
    // until they let go; where they let go decides whether following resumes.
    const held = useRef(false);
    // Where the region was last put or seen, and whether a hand is on it.
    const place = useRef<ScrollPlace | null>(null);
    const [hand] = useState(handScroll);

    const toEnd = useCallback((element: T) => {
        element.scrollTop = element.scrollHeight;
        place.current = scrollPlace(element);
    }, []);

    const onScroll = useCallback(() => {
        const element = ref.current;
        if (!element) return;
        const was = place.current;
        const now = scrollPlace(element);
        place.current = now;
        following.current = following.current
            ? !leftTheEnd(was, now, AT_BOTTOM, held.current || hand.recent())
            : belowView(now) <= AT_BOTTOM;
    }, [hand]);

    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        const down = (event: PointerEvent) => {
            if (event.target === element) held.current = true;
        };
        // Let go still on the tail (no scroll took them off it): catch up with
        // whatever arrived while they held it.
        const up = () => {
            if (!held.current) return;
            held.current = false;
            if (following.current) toEnd(element);
        };
        element.addEventListener("wheel", hand.note, { passive: true });
        element.addEventListener("touchmove", hand.note, { passive: true });
        element.addEventListener("keydown", hand.key);
        element.addEventListener("pointerdown", down);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
        return () => {
            element.removeEventListener("wheel", hand.note);
            element.removeEventListener("touchmove", hand.note);
            element.removeEventListener("keydown", hand.key);
            element.removeEventListener("pointerdown", down);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
        };
    }, [hand, toEnd]);

    const stick = useCallback(() => {
        following.current = true;
        const element = ref.current;
        if (element) toEnd(element);
    }, [toEnd]);

    useEffect(() => {
        const element = ref.current;
        if (!element || !enabled || !following.current || held.current) return;
        toEnd(element);
    }, [content, enabled, toEnd]);

    // One object for the life of the region: callers put it in effect
    // dependencies, and a new one on every render would make those effects run on
    // every render - which for `stick` would mean never letting go of the bottom.
    return useMemo(() => ({ ref, onScroll, stick }), [onScroll, stick]);
}
