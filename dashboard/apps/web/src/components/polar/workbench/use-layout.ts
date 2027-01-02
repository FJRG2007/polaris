"use client";

/**
 * The workbench's layout while it is on screen: changed at once, kept for this
 * tab of the browser when the person walks to another page and back, and stored
 * on the server behind it, so the same tabs are open on the next visit
 * (`lib/polar/workbench/layout-keeper`).
 */

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { WorkbenchLayout } from "@/lib/polar/workbench/layout";
import {
    layoutKeeper,
    type ChangeLayout,
    type StoredLayout
} from "@/lib/polar/workbench/layout-keeper";

export function useLayout(
    userId: string,
    first: StoredLayout,
    /** Off while somebody else's account is being looked at. */
    saves: boolean
): [WorkbenchLayout, ChangeLayout] {
    const [keeper] = useState(() => layoutKeeper(userId, first, saves));
    const layout = useSyncExternalStore(keeper.subscribe, keeper.layout, keeper.layout);

    // Before anything is painted, and before the address opens something in it.
    useLayoutEffect(() => keeper.resume(), [keeper]);

    useEffect(() => {
        const leave = () => keeper.leave();
        const hidden = () => {
            if (document.visibilityState === "hidden") leave();
        };
        window.addEventListener("pagehide", leave);
        document.addEventListener("visibilitychange", hidden);
        return () => {
            window.removeEventListener("pagehide", leave);
            document.removeEventListener("visibilitychange", hidden);
            void keeper.save();
        };
    }, [keeper]);

    return [layout, keeper.change];
}
