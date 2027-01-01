"use client";

/** What the sidebar keeps with the workbench's layout, and how it is changed.
 *  Null where there is no layout to keep it in. */

import { createContext } from "react";
import type { CardPart } from "@/lib/polar/workbench/layout";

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
    /** The agents section is not shown. */
    readonly agentsHidden: boolean;
    readonly setAgentsHidden: (on: boolean) => void;
    readonly cardHidden: ReadonlySet<CardPart>;
    readonly toggleCardPart: (part: CardPart) => void;
    readonly notes: Readonly<Record<string, string>>;
    readonly setNote: (sessionId: string, note: string) => void;
} | null>(null);
