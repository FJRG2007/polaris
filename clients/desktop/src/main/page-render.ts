/**
 * A Polaris window never stays on a page that did not render.
 *
 * Two things left one there until the app was quit, since it has no address bar
 * and nobody presses reload in it:
 *
 * - a page whose stylesheet or script was never served (an instance rolling over
 *   to its update): raw HTML, or a skeleton that nothing fills;
 * - the instance's "This page kept redirecting" page, answered when such a page
 *   had been reloaded a few times in a row.
 *
 * The dashboard recovers by itself (`recoverMissingChunks`), but only the one
 * that is up to date; this is the same watch from outside, so it works against
 * every instance. A page holding something unsaved is left alone.
 *
 * No `electron` import: the window's contents are handed in, so the rules are
 * tested with a fake.
 */

import { isServerUrl } from "./navigation";

/** The instance's redirect trail (`apps/web/src/lib/redirect-loop.ts`). */
export const TRAIL_COOKIE = "polaris.hops";

/** The status the instance answers its redirect-loop page with. */
export const LOOP_STATUS = 508;

/** The waits before loading a raw page again: longer than the page's own reload,
 *  so an up-to-date instance gets there first, then backing off. */
export const RAW_DELAYS_MS: readonly number[] = [5_000, 15_000, 60_000];

/** How long after the loop page was left once that the same address is not
 *  loaded again by itself: a real loop stays on the page that explains it. */
export const LOOP_RETRY_GAP_MS = 60_000;
const LOOP_DELAY_MS = 2_000;

/**
 * Asked of a loaded page: "whole", "raw" (a file of the build is missing), or
 * "busy" (missing, but reloading would lose something - `polarisMoveCheck`).
 * A stylesheet that failed leaves an empty sheet, so one with no rules is asked
 * for again and only an answer that is not CSS counts.
 */
export const RENDER_CHECK_SCRIPT = `(async () => {
    const build = "/_next/static/";
    let raw = performance.getEntriesByType("resource").some((entry) =>
        entry.name.includes(build) && entry.name.split("?")[0].endsWith(".js") && entry.responseStatus >= 400);
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        if (raw) break;
        if (!link.href.includes(build)) continue;
        try {
            if (link.sheet && link.sheet.cssRules.length > 0) continue;
        } catch {
            continue;
        }
        try {
            const answer = await fetch(link.href, { cache: "reload" });
            if (answer.ok && (answer.headers.get("content-type") || "").startsWith("text/css")) continue;
        } catch {}
        raw = true;
    }
    if (!raw) return "whole";
    const check = window.polarisMoveCheck;
    return !check || typeof check.safe !== "function" || check.safe() ? "raw" : "busy";
})()`;

export interface RenderedContents {
    on(event: "did-finish-load", listener: () => void): unknown;
    on(event: "did-navigate", listener: (event: unknown, url: string, status: number) => void): unknown;
    getURL(): string;
    isDestroyed(): boolean;
    executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
    reload(): void;
    reloadIgnoringCache(): void;
    readonly session: { readonly cookies: { remove(url: string, name: string): Promise<void>; }; };
}

/** Forget the hops the instance counted for this window: the load that follows
 *  is this app asking again, not a redirect. Never throws. */
export async function forgetTrail(contents: Pick<RenderedContents, "getURL" | "session">): Promise<void> {
    try {
        await contents.session.cookies.remove(contents.getURL(), TRAIL_COOKIE);
    } catch {
        // No cookie to reach (a local page, a window closing): nothing to forget.
    }
}

/** Watch one Polaris window's pages. */
export function watchPageRender(contents: RenderedContents, server: () => string | null, now: () => number = Date.now): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    /** When each address was last taken off the loop page by itself. */
    const unstuck = new Map<string, number>();
    const onServer = () => {
        const origin = server();
        return Boolean(origin) && !contents.isDestroyed() && isServerUrl(contents.getURL(), origin!);
    };
    const check = async () => (onServer() ? contents.executeJavaScript(RENDER_CHECK_SCRIPT, true).catch(() => null) : null);
    const later = (ms: number, run: () => Promise<void>) => {
        clearTimeout(timer);
        timer = setTimeout(() => void run(), ms);
    };

    contents.on("did-navigate", (_event, url, status) => {
        const origin = server();
        if (status !== LOOP_STATUS || !origin || !isServerUrl(url, origin)) return;
        void forgetTrail(contents);
        const last = unstuck.get(url);
        if (last !== undefined && now() - last < LOOP_RETRY_GAP_MS) return;
        unstuck.clear();
        unstuck.set(url, now());
        later(LOOP_DELAY_MS, async () => {
            await forgetTrail(contents);
            if (onServer() && contents.getURL() === url) contents.reload();
        });
    });
    contents.on("did-finish-load", () => {
        void check().then((found) => {
            if (found === "whole") attempt = 0;
            if (found !== "raw") return;
            const delay = RAW_DELAYS_MS[Math.min(attempt, RAW_DELAYS_MS.length - 1)]!;
            later(delay, async () => {
                // Asked again: the page may have recovered, or been typed into.
                if ((await check()) !== "raw") return;
                attempt += 1;
                await forgetTrail(contents);
                if (!contents.isDestroyed()) contents.reloadIgnoringCache();
            });
        });
    });
}
