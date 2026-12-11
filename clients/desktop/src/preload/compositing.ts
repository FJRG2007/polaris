/**
 * Marks the page's root while the window is drawn in software
 * (`shared/compositing.ts`), so the dashboard's stylesheet can drop what is
 * costly to draw there. The root exists before anything is drawn; a preload
 * can run before the parser has made it, so it is marked the moment it does.
 */

import { SOFTWARE_COMPOSITING_ARGUMENT, SOFTWARE_COMPOSITING_ATTRIBUTE } from "@/shared/compositing";

export function markSoftwareCompositing(argv: readonly string[]): void {
    if (!argv.includes(SOFTWARE_COMPOSITING_ARGUMENT) || typeof document === "undefined") return;
    const mark = () => document.documentElement.setAttribute(SOFTWARE_COMPOSITING_ATTRIBUTE, "");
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
