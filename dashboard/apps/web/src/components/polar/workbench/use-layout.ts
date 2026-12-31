"use client";

/**
 * The workbench's layout while it is on screen: changed at once, kept for this
 * tab of the browser when the person walks to another page and back, and stored
 * on the server behind it, so the same tabs are open on the next visit.
 */

import { writeWarmLayout } from "@/lib/polar/workbench/warm";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkbenchLayout } from "@/lib/polar/workbench/layout";

/** How long after the last change the layout is stored: a drag is one write. */
const SAVE_MS = 800;
const ROUTE = "/api/polar/workbench";

export type ChangeLayout = (change: (layout: WorkbenchLayout) => WorkbenchLayout) => void;

export function useLayout(
    first: WorkbenchLayout,
    /** Off while somebody else's account is being looked at. */
    saves: boolean
): [WorkbenchLayout, ChangeLayout] {
    const [layout, setLayout] = useState(first);
    const now = useRef(layout);
    const unsaved = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const save = useCallback((leaving: boolean) => {
        clearTimeout(timer.current);
        if (!unsaved.current) return;
        unsaved.current = false;
        void fetch(ROUTE, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(now.current),
            // Outlives the page; browsers cap such a body at 64 KiB.
            keepalive: leaving
        })
            .then((response) => {
                // Refused for what it is, not for now: the same again is no better.
                if (response.status >= 500) unsaved.current = true;
            })
            .catch(() => {
                unsaved.current = true;
            });
    }, []);

    const change = useCallback<ChangeLayout>(
        (step) => {
            const next = step(now.current);
            if (next === now.current) return;
            now.current = next;
            writeWarmLayout(next);
            setLayout(next);
            if (!saves) return;
            unsaved.current = true;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => save(false), SAVE_MS);
        },
        [save, saves]
    );

    useEffect(() => {
        const leave = () => save(true);
        const hidden = () => {
            if (document.visibilityState === "hidden") save(true);
        };
        window.addEventListener("pagehide", leave);
        document.addEventListener("visibilitychange", hidden);
        return () => {
            window.removeEventListener("pagehide", leave);
            document.removeEventListener("visibilitychange", hidden);
            save(false);
        };
    }, [save]);

    return [layout, change];
}
