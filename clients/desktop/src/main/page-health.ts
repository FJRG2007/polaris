/**
 * The main window's page failing, noticed without anybody asking and answered
 * with the app's own recovery screen laid over it (`page-failure.ts` holds the
 * rules). The screen is a page of this app's own files in its own process, so
 * it draws whether the instance's page crashed, hung, errored or never loaded.
 * The events themselves are logged by `perf-watch.ts`.
 */

import type { BrowserWindow } from "electron";
import { attachRecoveryView } from "./windows";
import { createPageWatch, PAGE_PROBE_SCRIPT, readVerdict, type PageFailure, type PageWatch } from "./page-failure";

/** When a loaded page is asked how it is: soon, and again for an error that
 *  comes with hydration. */
const PROBE_AFTER_MS = [1_000, 8_000] as const;

export interface PageHealth {
    readonly watch: PageWatch;
    /** The recovery screen's Reload. */
    readonly reload: () => void;
}

export interface PageHealthOptions {
    /** The screen went up or came down: to redraw it and keep the host's health. */
    readonly changed: (failure: PageFailure | null) => void;
    /** Where Reload goes when the page has no address of its own. */
    readonly home: () => string | null;
}

export function watchPageHealth(window: BrowserWindow, options: PageHealthOptions): PageHealth {
    const contents = window.webContents;
    let detach: (() => void) | null = null;
    // Set while this app ends a hung renderer itself, so its crash is not counted as one.
    let ending = false;
    const probes = new Set<ReturnType<typeof setTimeout>>();

    const load = () => {
        if (window.isDestroyed()) return;
        const home = options.home();
        if (/^https?:/.test(contents.getURL())) contents.reload();
        else if (home) void contents.loadURL(home).catch(() => undefined);
    };
    const watch = createPageWatch({
        show: (failure) => {
            if (window.isDestroyed()) return;
            detach ??= attachRecoveryView(window);
            options.changed(failure);
        },
        clear: () => {
            detach?.();
            detach = null;
            options.changed(null);
        },
        // Not from inside the event that reports the crash (electron#51900).
        reload: () => setImmediate(load),
        now: Date.now,
        later: (work, ms) => {
            const timer = setTimeout(work, ms);
            return () => clearTimeout(timer);
        }
    });

    const probe = (ms: number) => {
        const timer = setTimeout(() => {
            probes.delete(timer);
            if (window.isDestroyed() || contents.isCrashed() || contents.isLoadingMainFrame()) return;
            void contents
                .executeJavaScript(PAGE_PROBE_SCRIPT, true)
                .then((raw: unknown) => watch.probed(readVerdict(raw)))
                .catch(() => undefined);
        }, ms);
        probes.add(timer);
    };
    const stopProbes = () => {
        for (const timer of probes) clearTimeout(timer);
        probes.clear();
    };

    contents.on("did-start-navigation", (details) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        stopProbes();
        watch.navigationStarted();
    });
    contents.on("dom-ready", () => watch.domReady());
    // A download or an empty answer ends with no document: nothing is stuck.
    contents.on("did-stop-loading", () => watch.domReady());
    contents.on("did-finish-load", () => PROBE_AFTER_MS.forEach(probe));
    contents.on("did-navigate-in-page", () => probe(PROBE_AFTER_MS[0]));
    // An error boundary logs what it caught: look again then, one look at a time.
    contents.on("console-message", (details) => {
        if (details.level === "error" && probes.size === 0) probe(PROBE_AFTER_MS[0]);
    });
    contents.on("render-process-gone", (_event, details) => {
        stopProbes();
        if (ending) {
            ending = false;
            setImmediate(load);
            return;
        }
        watch.crashed(details.reason);
    });
    contents.on("unresponsive", () => watch.hung());
    contents.on("responsive", () => watch.responsive());
    window.on("closed", () => {
        stopProbes();
        watch.dispose();
    });

    return {
        watch,
        reload: () => {
            if (window.isDestroyed()) return;
            // A page stuck in its own script never gets to a plain reload.
            if (watch.failure()?.kind === "hung") {
                ending = true;
                contents.forcefullyCrashRenderer();
                return;
            }
            load();
        }
    };
}
