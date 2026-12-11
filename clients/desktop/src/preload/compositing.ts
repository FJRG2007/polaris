/**
 * Marks the page's root while the window is drawn in software
 * (`shared/compositing.ts`), so the dashboard's stylesheet can drop what is
 * costly to draw there. The root exists before anything is drawn; a preload
 * can run before the parser has made it, so it is marked the moment it does.
 * The main process tells the page again whenever the state changes.
 */

import { SOFTWARE_COMPOSITING_ARGUMENT, SOFTWARE_COMPOSITING_ATTRIBUTE } from "@/shared/compositing";

function setSoftwareCompositing(on: boolean): void {
    if (typeof document === "undefined") return;
    const mark = () => document.documentElement.toggleAttribute(SOFTWARE_COMPOSITING_ATTRIBUTE, on);
    if (document.documentElement) {
        mark();
        return;
    }
    const watch = new MutationObserver(() => {
        if (!document.documentElement) return;
        watch.disconnect();
        mark();
    });
    watch.observe(document, { childList: true });
}

export function markSoftwareCompositing(argv: readonly string[]): void {
    if (argv.includes(SOFTWARE_COMPOSITING_ARGUMENT)) setSoftwareCompositing(true);
}

/** Follows the main process's word on the state (`main/windows.ts`); anything but a boolean is ignored. */
export function followSoftwareCompositing(listen: (heard: (value: unknown) => void) => void): void {
    listen((value) => {
        if (typeof value === "boolean") setSoftwareCompositing(value);
    });
}
