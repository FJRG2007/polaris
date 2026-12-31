"use client";

/**
 * What a tab of the workbench hands to what it shows. The chat and the Code
 * thread read it to know they are one of several on screen: they draw no list
 * of their own, take no address, and ask the workbench to open things beside
 * them. Null everywhere else - the side panel, the extension - where Polar is
 * alone and behaves as it always has.
 */

import { createPortal } from "react-dom";
import type { ModelChoice } from "@/lib/polar/shared";
import type { PolarCodeAccess } from "@/lib/polar/code";
import type { PickedElement } from "@/lib/agents/preview-picker";
import { createContext, useContext, type ReactNode } from "react";
import type { Tab, TabTarget } from "@/lib/polar/workbench/layout";
import type { PolarCodeHistory } from "@/components/polar/polar-code";
import type { SkillTrial } from "@/components/polar/polar-skill-trial";
import type { PolarSidebar } from "@/components/polar/use-polar-sidebar";

export interface PolarPane {
    readonly tab: Tab;
    /** On screen, as opposed to kept behind another tab. */
    readonly visible: boolean;
    /** The one the keyboard is for. */
    readonly focused: boolean;
    /** Where this tab's own buttons go, on its group's strip. */
    readonly slot: HTMLElement | null;
    /** The lists, read once for the whole workbench. */
    readonly sidebar: PolarSidebar;
    readonly access: PolarCodeAccess | null;
    readonly history: PolarCodeHistory;
    readonly refreshCode: () => void;
    /** Shows something in a tab of its own; `beside` puts it in the group to
     *  the right, splitting one off when there is none. */
    readonly open: (target: TabTarget, options?: { title?: string; beside?: boolean }) => void;
    /** This tab shows something else now: a new chat got its first message. */
    readonly become: (target: TabTarget) => void;
    readonly toggleSidebar: () => void;
}

const PaneContext = createContext<PolarPane | null>(null);

export const PolarPaneProvider = PaneContext.Provider;

export function usePolarPane(): PolarPane | null {
    return useContext(PaneContext);
}

/** The buttons of what a tab shows, drawn on the strip above it. */
export function PaneActions({ children }: { children: ReactNode }) {
    const pane = usePolarPane();
    return pane?.visible && pane.slot ? createPortal(children, pane.slot) : null;
}

/** What a tab is opened with besides its target: read once, by the tab. */
export interface Handed {
    readonly prompt?: string | null;
    readonly model?: ModelChoice | null;
    readonly agent?: string | null;
    readonly skill?: SkillTrial | null;
}

const handed = new Map<string, Handed>();

export function handTo(tabId: string, what: Handed): void {
    handed.set(tabId, what);
}

export function takeHanded(tabId: string): Handed | null {
    const what = handed.get(tabId) ?? null;
    handed.delete(tabId);
    return what;
}

type Pick = (element: PickedElement) => void;
const picking = new Map<string, Set<Pick>>();

/** Hears what is picked in a session's preview, whichever tab it is in. */
export function onSessionPick(sessionId: string, pick: Pick): () => void {
    const list = picking.get(sessionId) ?? new Set<Pick>();
    picking.set(sessionId, list.add(pick));
    return () => {
        list.delete(pick);
        if (list.size === 0) picking.delete(sessionId);
    };
}

/** False when no open thread of the session was there to take it. */
export function pickForSession(sessionId: string, element: PickedElement): boolean {
    const list = picking.get(sessionId);
    list?.forEach((pick) => pick(element));
    return Boolean(list?.size);
}
