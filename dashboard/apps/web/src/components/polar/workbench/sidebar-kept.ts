"use client";

/** What the sidebar keeps with the workbench's layout, and how it is changed.
 *  Null where there is no layout to keep it in. */

import { createContext, useMemo } from "react";
import * as bench from "@/lib/polar/workbench/layout";
import type { ChangeLayout } from "@/lib/polar/workbench/layout-keeper";

export interface SidebarKeeping {
    /** Sessions whose notifications are off. */
    readonly muted: ReadonlySet<string>;
    readonly setMuted: (sessionId: string, on: boolean) => void;
    /** The sessions the person placed by hand, first to last. */
    readonly order: readonly string[];
    readonly setOrder: (order: readonly string[]) => void;
    /** The agents section sits above the projects. */
    readonly agentsFirst: boolean;
    readonly setAgentsFirst: (on: boolean) => void;
    /** The agents section is not shown. */
    readonly agentsHidden: boolean;
    readonly setAgentsHidden: (on: boolean) => void;
    readonly cardHidden: ReadonlySet<bench.CardPart>;
    readonly toggleCardPart: (part: bench.CardPart) => void;
    readonly notes: Readonly<Record<string, string>>;
    readonly setNote: (sessionId: string, note: string) => void;
}

export const SidebarKept = createContext<SidebarKeeping | null>(null);

const NO_ORDER: readonly string[] = [];

/** Those choices, read from a layout: the workbench and the pages around it
 *  draw the same sidebar from the same ones. */
export function useSidebarKept(layout: bench.WorkbenchLayout, change: ChangeLayout): SidebarKeeping {
    return useMemo(
        () => ({
            muted: new Set(layout.muted),
            setMuted: (sessionId: string, on: boolean) =>
                change((now) => bench.setMuted(now, sessionId, on)),
            order: layout.order ?? NO_ORDER,
            setOrder: (order: readonly string[]) =>
                change((now) => ({ ...now, order: [...order] })),
            agentsFirst: layout.agentsFirst ?? false,
            setAgentsFirst: (agentsFirst: boolean) =>
                change((now) => ({ ...now, agentsFirst })),
            agentsHidden: layout.agentsHidden ?? false,
            setAgentsHidden: (agentsHidden: boolean) =>
                change((now) => ({ ...now, agentsHidden })),
            cardHidden: new Set(layout.cardHidden),
            toggleCardPart: (part: bench.CardPart) =>
                change((now) => bench.toggleCardPart(now, part)),
            notes: layout.notes ?? {},
            setNote: (sessionId: string, note: string) =>
                change((now) => bench.setNote(now, sessionId, note))
        }),
        [
            layout.muted,
            layout.order,
            layout.agentsFirst,
            layout.agentsHidden,
            layout.cardHidden,
            layout.notes,
            change
        ]
    );
}
