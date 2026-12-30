"use client";

/**
 * The sections of the page on screen, listed in the app's sidebar. A page hands
 * them over with `usePageSections` instead of drawing a row of tabs of its own,
 * and the sidebar draws them as one more group (see AppSidebar).
 */

import { usePathname } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

export interface PageSection {
    readonly id: string;
    /** Already in the reader's language. */
    readonly label: string;
    readonly icon: LucideIcon;
    /** The section's own address. Without one it is a tab of this page, kept in `?tab=`. */
    readonly href?: string;
}

export interface PageSectionsSpec {
    /** The record the sections belong to, already in the reader's language. */
    readonly heading: string;
    readonly sections: readonly PageSection[];
    /** The tab on screen; sections with an `href` are marked from the path instead. */
    readonly current?: string;
    readonly onSelect?: (id: string) => void;
}

export interface PageSectionsEntry extends PageSectionsSpec {
    readonly key: string;
}

const NONE: readonly PageSectionsEntry[] = [];
let entries: readonly PageSectionsEntry[] = NONE;
const listeners = new Set<() => void>();

function publish(key: string, entry: PageSectionsEntry | null): void {
    const others = entries.filter((one) => one.key !== key);
    entries = entry ? [...others, entry] : others;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** What the sidebar and the phone's drawer draw. */
export function usePageSectionEntries(): readonly PageSectionsEntry[] {
    return useSyncExternalStore(
        subscribe,
        () => entries,
        () => NONE
    );
}

/** Lists a page's sections in the sidebar while the page is mounted; null lists none. */
export function usePageSections(key: string, spec: PageSectionsSpec | null): void {
    const pathname = usePathname();
    const latest = useRef(spec);
    latest.current = spec;
    const signature = spec
        ? JSON.stringify([
              pathname,
              spec.heading,
              spec.current,
              spec.sections.map((section) => [section.id, section.label, section.href])
          ])
        : "";
    const entry = useMemo<PageSectionsEntry | null>(() => {
        const now = latest.current;
        if (!now || !signature) return null;
        return {
            key,
            heading: now.heading,
            current: now.current,
            sections: now.sections,
            onSelect: now.onSelect ? (id) => latest.current?.onSelect?.(id) : undefined
        };
    }, [key, signature]);
    useEffect(() => {
        publish(key, entry);
        return () => publish(key, null);
    }, [key, entry]);

    // A link to `?tab=` opens that tab, once, when the page first offers it.
    const opened = useRef(false);
    useEffect(() => {
        const now = latest.current;
        if (opened.current || !now?.onSelect) return;
        const asked = new URLSearchParams(window.location.search).get("tab");
        if (!asked) opened.current = true;
        else if (now.sections.some((section) => section.id === asked)) {
            opened.current = true;
            if (asked !== now.current) now.onSelect(asked);
        }
    }, [entry]);
}
