"use client";

/**
 * Zoom and pan on the tracks, the way a video editor answers them.
 *
 * Ctrl+wheel (which is also what a trackpad pinch sends) and a two finger pinch
 * zoom around the pointer. A sideways or Shift wheel pans, and so does a plain
 * wheel or a drag on the ruler, or a middle button drag anywhere. A plain wheel
 * over the tracks is left to the page, which may need it to reach more cameras.
 */

import { useEffect, useRef } from "react";

export interface TrackGestures {
    /** `factor` below 1 zooms in; `fraction` is where along the ruler. */
    zoom: (factor: number, fraction: number) => void;
    /** Move by a part of what is on screen, positive for later. */
    pan: (part: number) => void;
}

export function useTrackGestures(element: HTMLElement | null, gestures: TrackGestures): void {
    const latest = useRef(gestures);
    latest.current = gestures;

    useEffect(() => {
        if (!element) return;
        const box = () => element.querySelector("[data-ruler]")?.getBoundingClientRect();
        const fraction = (clientX: number) => {
            const ruler = box();
            return ruler && ruler.width > 0 ? (clientX - ruler.left) / ruler.width : 0.5;
        };
        const part = (pixels: number) => pixels / (box()?.width || 800);
        const onRuler = (target: EventTarget | null) =>
            target instanceof Element && target.closest("[data-ruler]") !== null;

        // Registered by hand: React's wheel listener is passive, so it could not
        // keep Ctrl+wheel from zooming the page.
        const wheel = (event: WheelEvent) => {
            const unit = event.deltaMode === 1 ? 16 : 1;
            const x = event.deltaX * unit;
            const y = event.deltaY * unit;
            if (event.ctrlKey || event.metaKey) {
                event.preventDefault();
                const step = Math.max(-50, Math.min(50, y));
                latest.current.zoom(Math.exp(step * 0.006), fraction(event.clientX));
            } else if (event.shiftKey || Math.abs(x) > Math.abs(y) || onRuler(event.target)) {
                event.preventDefault();
                latest.current.pan(part(x || y));
            }
        };

        const fingers = new Map<number, number>();
        let dragging: { id: number; x: number } | null = null;
        const spread = () => {
            const [a = 0, b = 0] = [...fingers.values()];
            return { distance: Math.abs(a - b), middle: (a + b) / 2 };
        };
        const down = (event: PointerEvent) => {
            if (event.pointerType === "touch") fingers.set(event.pointerId, event.clientX);
            if (event.button === 1 || (event.button === 0 && onRuler(event.target))) {
                event.preventDefault();
                dragging = { id: event.pointerId, x: event.clientX };
            }
        };
        const move = (event: PointerEvent) => {
            if (fingers.has(event.pointerId)) {
                const before = spread();
                fingers.set(event.pointerId, event.clientX);
                if (fingers.size === 2) {
                    const after = spread();
                    if (before.distance > 8 && after.distance > 8)
                        latest.current.zoom(
                            before.distance / after.distance,
                            fraction(after.middle)
                        );
                    dragging = null;
                    return;
                }
            }
            if (dragging?.id !== event.pointerId) return;
            latest.current.pan(part(dragging.x - event.clientX));
            dragging.x = event.clientX;
        };
        const up = (event: PointerEvent) => {
            fingers.delete(event.pointerId);
            if (dragging?.id === event.pointerId) dragging = null;
        };

        element.addEventListener("wheel", wheel, { passive: false });
        element.addEventListener("pointerdown", down, true);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
        return () => {
            element.removeEventListener("wheel", wheel);
            element.removeEventListener("pointerdown", down, true);
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
        };
    }, [element]);
}
