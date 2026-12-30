/**
 * When the Polaris page counts as broken, and what takes it out of that. Pure,
 * with no `electron` import: `page-health.ts` wires it to the window and lays
 * the app's own recovery screen over the page. Nothing here depends on anything
 * the instance serves, so a dashboard that cannot draw still leaves a way to
 * reload, switch host and manage the app.
 *
 * Electron Fiddle reloads a gone renderer a capped number of times; VS Code asks
 * to reopen, close or keep waiting on a gone or unresponsive window. The same
 * here: one crash reloads by itself, a second within a minute shows the screen.
 */

import { crashStep } from "./page-recovery";

export type FailureKind = "crashed" | "hung" | "load-failed" | "load-timeout" | "app-error" | "blank";

/** How long a load may go without a document before it counts as stuck. */
export const LOAD_TIMEOUT_MS = 45_000;

export type PageVerdict = "ok" | "app-error" | "blank";

/**
 * Asked of the page: Next's bare "Application error" screen (no shell around
 * it), the dashboard's own last-resort boundary (`data-polaris-crash`), or a
 * body that draws nothing at all. Only reads.
 */
export const PAGE_PROBE_SCRIPT = `(() => {
    if (document.documentElement.hasAttribute("data-polaris-crash")) return "app-error";
    const body = document.body;
    if (!body) return "blank";
    const heading = body.querySelector("h2");
    if (heading && /^Application error: a (client|server)-side exception/.test(heading.textContent || "") && !body.querySelector("nav, main")) return "app-error";
    const drawn = Array.from(body.children).some((node) => !/^(SCRIPT|STYLE|TEMPLATE|LINK|META|NOSCRIPT|NEXT-ROUTE-ANNOUNCER)$/.test(node.tagName));
    return drawn || (body.textContent || "").trim() ? "ok" : "blank";
})()`;

/** The probe's answer; anything unexpected is no verdict against the page. */
export function readVerdict(raw: unknown): PageVerdict {
    return raw === "app-error" || raw === "blank" ? raw : "ok";
}

export interface PageFailure {
    readonly kind: FailureKind;
    /** What is known about why, in words; null when the kind says it all. */
    readonly detail: string | null;
}

export interface PageWatchDeps {
    readonly show: (failure: PageFailure) => void;
    readonly clear: () => void;
    readonly reload: () => void;
    readonly now: () => number;
    /** Returns the way to cancel it. */
    readonly later: (work: () => void, ms: number) => () => void;
}

export function createPageWatch(deps: PageWatchDeps) {
    let failure: PageFailure | null = null;
    let lastCrashAt: number | null = null;
    /** The load under way already failed: its finished event says nothing good. */
    let loadFailed = false;
    let cancelTimeout: (() => void) | null = null;

    const stopTimer = () => {
        cancelTimeout?.();
        cancelTimeout = null;
    };
    const fail = (kind: FailureKind, detail: string | null = null) => {
        stopTimer();
        if (failure?.kind === kind && failure.detail === detail) return;
        failure = { kind, detail };
        deps.show(failure);
    };
    const clear = () => {
        if (!failure) return;
        failure = null;
        deps.clear();
    };

    return {
        failure: (): PageFailure | null => failure,
        /** Another document began loading in the main frame. The screen stays up
         *  until the new one proves itself, so it never flickers. */
        navigationStarted(): void {
            loadFailed = false;
            stopTimer();
            cancelTimeout = deps.later(() => fail("load-timeout"), LOAD_TIMEOUT_MS);
        },
        /** The document is there: it is no longer stuck loading. */
        domReady(): void {
            stopTimer();
        },
        failedLoad(detail: string | null): void {
            loadFailed = true;
            fail("load-failed", detail);
        },
        probed(verdict: PageVerdict): void {
            if (loadFailed) return;
            if (verdict === "ok") clear();
            else fail(verdict);
        },
        crashed(reason: string): void {
            const step = crashStep(reason, deps.now(), lastCrashAt);
            if (step === "ignore") return;
            lastCrashAt = deps.now();
            stopTimer();
            if (step === "reload") deps.reload();
            else fail("crashed", reason);
        },
        hung(): void {
            fail("hung");
        },
        responsive(): void {
            if (failure?.kind === "hung") clear();
        },
        /** "Wait": put the screen away and leave the page as it is. */
        dismiss(): void {
            clear();
        },
        dispose(): void {
            stopTimer();
        }
    };
}

export type PageWatch = ReturnType<typeof createPageWatch>;
