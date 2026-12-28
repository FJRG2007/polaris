"use client";

/** Fitting a board into whatever room the screen leaves it. */

import { useLayoutEffect, useRef, useState } from "react";

export interface Size {
    readonly width: number;
    readonly height: number;
}

/** The largest box of `ratio` (width over height) that fits inside `room`. */
export function fitBoard(room: Size, ratio: number): Size {
    const width = Math.max(0, Math.floor(Math.min(room.width, room.height * ratio)));
    return { width, height: Math.floor(width / ratio) };
}

/** Measures the element given the ref and fits a box of `ratio` inside it.
 *  Null until it has been measured, or where nothing can measure it. */
export function useFit<E extends HTMLElement>(ratio: number) {
    const ref = useRef<E>(null);
    const [size, setSize] = useState<Size | null>(null);
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(([entry]) => {
            if (!entry) return;
            const next = fitBoard(entry.contentRect, ratio);
            setSize(next.width ? next : null);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [ratio]);
    return [ref, size] as const;
}
