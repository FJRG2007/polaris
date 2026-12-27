"use client";

/**
 * The room a camera's footage takes before any of it has loaded.
 *
 * A video element has no shape until its metadata arrives, so a player sized by
 * it moves the whole page on every change of recording. The box is sized from the
 * shape this camera's footage had last time, 16:9 until one has been seen.
 */

import { useCallback, useState, type ReactNode } from "react";

const DEFAULT_SHAPE = 16 / 9;
const STORE = "polaris.places.cameraShapes";

function plausible(shape: unknown): shape is number {
    return typeof shape === "number" && shape >= 0.25 && shape <= 4;
}

/** The stored shapes, ignoring anything that is not one. */
function stored(): Record<string, number> {
    try {
        const value: unknown = JSON.parse(window.localStorage.getItem(STORE) ?? "{}");
        if (!value || typeof value !== "object") return {};
        return Object.fromEntries(
            Object.entries(value).filter((entry): entry is [string, number] => plausible(entry[1]))
        );
    } catch {
        return {};
    }
}

export function useCameraShapes() {
    // Read on the first client render; nothing drawn on the server depends on it.
    const [shapes, setShapes] = useState<Record<string, number>>(() =>
        typeof window === "undefined" ? {} : stored()
    );
    const of = useCallback((cameraId: string) => shapes[cameraId] ?? DEFAULT_SHAPE, [shapes]);
    const learn = useCallback((cameraId: string, shape: number) => {
        if (!plausible(shape)) return;
        setShapes((current) => {
            if (Math.abs((current[cameraId] ?? 0) - shape) < 0.01) return current;
            const next = { ...current, [cameraId]: shape };
            try {
                window.localStorage.setItem(STORE, JSON.stringify(next));
            } catch {
                // Full or blocked storage: remembered for this visit only.
            }
            return next;
        });
    }, []);
    return { of, learn };
}

export function PlayerBox({
    shape,
    maxHeight,
    children
}: {
    shape: number;
    /** In viewport heights. */
    maxHeight: number;
    children: ReactNode;
}) {
    return (
        <div
            data-player-box=""
            className="mx-auto w-full overflow-hidden rounded-lg border border-border bg-black"
            style={{ aspectRatio: String(shape), maxWidth: `${maxHeight * shape}vh` }}
        >
            {children}
        </div>
    );
}
