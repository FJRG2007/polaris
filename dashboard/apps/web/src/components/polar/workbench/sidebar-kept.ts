"use client";

/** What the sidebar keeps with the workbench's layout, and how it is changed.
 *  Null where there is no layout to keep it in. */

import { createContext } from "react";

export const SidebarKept = createContext<{
    /** Sessions whose notifications are off. */
    readonly muted: ReadonlySet<string>;
    readonly setMuted: (sessionId: string, on: boolean) => void;
    /** The sessions the person placed by hand, first to last. */
    readonly order: readonly string[];
    readonly setOrder: (order: readonly string[]) => void;
    /** The agents section sits above the projects. */
    readonly agentsFirst: boolean;
    readonly setAgentsFirst: (on: boolean) => void;
} | null>(null);
