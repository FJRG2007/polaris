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
import type { Picked } from "@/lib/agents/preview-picker";
import { cn } from "@polaris/ui";
import { SlidersHorizontal } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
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
    /** What this tab shows was deleted: the tab goes, for good. */
    readonly gone: () => void;
    /** The task on screen in a pane beside this one, for an untouched new tab. */
    readonly borrowed: string | null;
    /** This new tab becomes a view of it. */
    readonly borrow: (view: Extract<TabTarget, { kind: "view" }>["view"]) => void;
    readonly toggleSidebar: () => void;
}

const PaneContext = createContext<PolarPane | null>(null);

export const PolarPaneProvider = PaneContext.Provider;

export function usePolarPane(): PolarPane | null {
    return useContext(PaneContext);
}

/** The buttons of what a tab shows, drawn on the strip above it. With `folded`
 *  they wait behind one button of that name, so the strip keeps its room for
 *  tabs; they stay mounted there, as a dialog one opened lives in it. */
export function PaneActions({ children, folded }: { children: ReactNode; folded?: string }) {
    const pane = usePolarPane();
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("pointerdown", away);
        document.addEventListener("keydown", escape);
        return () => {
            document.removeEventListener("pointerdown", away);
            document.removeEventListener("keydown", escape);
        };
    }, [open]);
    if (!pane?.visible || !pane.slot) return null;
    if (!folded) return createPortal(children, pane.slot);
    return createPortal(
        <div ref={box} className="relative flex">
            <button
                type="button"
                aria-expanded={open}
                aria-label={folded}
                title={folded}
                onClick={() => setOpen(!open)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-foreground/10 aria-expanded:text-foreground [@media(pointer:coarse)]:size-11"
            >
                <SlidersHorizontal className="size-4" />
            </button>
            <div
                role="group"
                aria-label={folded}
                hidden={!open}
                onClick={() => setOpen(false)}
                className={cn(
                    "absolute end-0 top-full z-40 mt-1 items-center gap-0.5 rounded-lg border border-border bg-elevated p-1 shadow-lg",
                    open && "flex"
                )}
            >
                {children}
            </div>
        </div>,
        pane.slot
    );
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

type Pick = (picked: Picked) => void;
const picking = new Map<string, Set<Pick>>();

/** Hears what is picked in a session's preview or its files, whichever tab it is in. */
export function onSessionPick(sessionId: string, pick: Pick): () => void {
    const list = picking.get(sessionId) ?? new Set<Pick>();
    picking.set(sessionId, list.add(pick));
    return () => {
        list.delete(pick);
        if (list.size === 0) picking.delete(sessionId);
    };
}

type Files = (files: File[]) => void;
const attaching = new Map<string, Set<Files>>();

/** Hears files made for a session's next message, such as a marked-up page. */
export function onSessionFiles(sessionId: string, take: Files): () => void {
    const list = attaching.get(sessionId) ?? new Set<Files>();
    attaching.set(sessionId, list.add(take));
    return () => {
        list.delete(take);
        if (list.size === 0) attaching.delete(sessionId);
    };
}

/** False when no open thread of the session was there to take them. */
export function filesForSession(sessionId: string, files: File[]): boolean {
    const list = attaching.get(sessionId);
    list?.forEach((take) => take(files));
    return Boolean(list?.size);
}

/** False when no open thread of the session was there to take it. */
export function pickForSession(sessionId: string, picked: Picked): boolean {
    const list = picking.get(sessionId);
    list?.forEach((pick) => pick(picked));
    return Boolean(list?.size);
}
