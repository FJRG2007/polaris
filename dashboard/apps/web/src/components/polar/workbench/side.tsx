"use client";

/** What every section of the workbench's sidebar is built from. */

import { createContext, type PointerEvent, type ReactNode } from "react";
import type { TabTarget } from "@/lib/polar/workbench/layout";

export const SIDE_ACTION =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11 [&_svg]:size-3.5";

export interface OpenFromList {
    (target: TabTarget, how: { title: string; preview?: boolean; beside?: boolean }): void;
}

/** What a sidebar row does to be dragged onto a pane; null where nothing can
 *  be dropped. */
export const SessionDrag = createContext<{
    readonly start: (sessionId: string, event: PointerEvent) => void;
    /** True right after a drag, so its release is not also a press. */
    readonly dragged: () => boolean;
} | null>(null);

/** A sidebar section's heading, which stays in view while its rows scroll. */
export function SideHeading({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
    return (
        <div className="sticky top-0 z-10 flex h-8 items-center gap-0.5 bg-muted ps-2 pe-1 text-[0.8125rem] font-medium text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{children}</span>
            {actions}
        </div>
    );
}

/** What the list on screen does with a row let go between two of its rows. */
export const sessionPlacer: {
    current: null | ((id: string, shown: readonly string[], target: string, after: boolean) => void);
} = { current: null };
