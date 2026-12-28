/**
 * Noticing that the deployment has moved on under an open tab.
 *
 * A tab left open across an update holds a build that is gone: its chunk URLs
 * 404 and the server has never heard of its action ids. `stale-build` catches
 * that after the fact, once something has already failed. This is the half that
 * runs before it - the tab asks what build is being served, and when the answer
 * stops matching the one it was given, it says so and offers the reload.
 *
 * Which is the whole point: nobody should learn that Polaris was updated by
 * having a click refused. Reloading is not done for them, because a reload costs
 * whatever is half-typed on the screen; it is offered, and it waits.
 *
 * The stamp is opaque on purpose. The endpoint answers without a session so the
 * poll costs nothing, and a build identifier handed to anyone who asks is a list
 * of the flaws this deployment has not been updated past yet.
 */

import { noteSkew } from "@/lib/update-skew";
import { staleBuildKind } from "@/lib/stale-build";
import { noteServerUpdating } from "@/lib/update-in-progress";

/** What the running build was when this document was served. Null on a build that
 *  carries no stamp - a source build, a dev run - and then there is nothing to
 *  compare against and the watcher stays quiet rather than guessing. */
let served: string | null = null;

/** Set once the answer has stopped matching. One-way: a tab that has seen a new
 *  build has a stale bundle whatever any later answer says. */
let moved = false;

/** Set once a call has been refused for holding this build's ids or chunks: the
 *  reader pressed something and it did nothing, so the update is wanted now,
 *  not at the next quiet moment. */
let refused = false;

const listeners = new Set<() => void>();

/** The builds this tab has been served, newest last. Session storage, so it
 *  outlives the reload that picked up a build and dies with the tab. */
const HISTORY_KEY = "polaris.servedBuilds";

/** Enough to cover a few deploys in one sitting; older ones are never answered. */
const HISTORY_LIMIT = 5;

function servedHistory(): string[] {
    try {
        const stored = JSON.parse(window.sessionStorage.getItem(HISTORY_KEY) ?? "[]");
        return Array.isArray(stored) ? stored.filter((v) => typeof v === "string") : [];
    } catch {
        return [];
    }
}

function noteServed(stamp: string): void {
    try {
        const history = servedHistory().filter((build) => build !== stamp);
        history.push(stamp);
        const kept = JSON.stringify(history.slice(-HISTORY_LIMIT));
        window.sessionStorage.setItem(HISTORY_KEY, kept);
    } catch {
        // Without the history a rollover can still be confirmed by asking twice.
    }
}

/** Told to the store by the shell, from the server that rendered the page. */
export function rememberServedBuild(stamp: string | null): void {
    if (served !== null) return;
    served = stamp;
    if (stamp !== null) noteServed(stamp);
}

/** The stamp the page was drawn with, as the root layout wrote it into the head.
 *  Read once at load: an error boundary that replaced the shell never had
 *  `rememberServedBuild` called, and still needs to know. */
const metaBuild: string | null =
    typeof document === "undefined"
        ? null
        : (document.querySelector('meta[name="polaris-build"]')?.getAttribute("content") ?? null);

/** What this document was served with, from the shell or from the page's head. */
export function servedBuild(): string | null {
    return served ?? metaBuild;
}

/** The longest one ask of `/api/version` may take before it counts as unanswered. */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * The build the server answers with right now.
 *
 * Undefined when it could not be asked (offline, an error status, no answer in
 * time, or `signal` aborted), null when the build carries no stamp. Never throws: every caller treats "could not ask" as
 * "nothing learned".
 */
export async function fetchCurrentBuild(
    signal?: AbortSignal | null
): Promise<string | null | undefined> {
    const probe = new AbortController();
    const giveUp = (): void => probe.abort();
    const timer = setTimeout(giveUp, PROBE_TIMEOUT_MS);
    signal?.addEventListener("abort", giveUp);
    if (signal?.aborted) giveUp();
    try {
        const response = await fetch("/api/version", { cache: "no-store", signal: probe.signal });
        if (!response.ok) return undefined;
        const data = (await response.json()) as { build?: unknown; updating?: unknown };
        // Learned while the server still answers, so the silence of the
        // rollover reads as "updating" on every device, not only the one that pressed it.
        if ("updating" in data) noteServerUpdating(data.updating === true);
        return typeof data.build === "string" ? data.build : null;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", giveUp);
    }
}

export function newBuildReady(): boolean {
    return moved;
}

/** Whether something already failed for want of the new build. */
export function staleFailureSeen(): boolean {
    return refused;
}

export function subscribeToBuild(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * Ask on any rejection that reads as a replaced build, wherever it came from.
 *
 * `runAction` asks for the calls that go through it, and the error boundaries ask
 * for the ones that reach them. Neither covers a call site that awaits an action
 * and handles its own result - and one of those, refused by a server that has
 * never heard of its action id, is the worst version of this: no error, no
 * boundary, no banner, and a button that simply does nothing when pressed.
 *
 * So the last resort is the rejection itself. Nothing is reloaded and nothing is
 * shown from here; it only asks the question, and the banner is what speaks.
 */
export function watchForStaleFailures(): () => void {
    const onRejection = (event: PromiseRejectionEvent) => {
        const reason = event.reason as { name?: string; message?: string } | null;
        const kind = staleBuildKind(reason);
        if (kind) void checkForNewBuild({ failed: kind === "action" });
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
}

/** In flight, so a burst of failures asks once rather than once each. */
let asking: Promise<boolean> | null = null;

/** How long a different answer has to hold before it counts. While an update
 *  rolls over both containers answer, so one odd answer proves nothing. */
const CONFIRM_MS = 20_000;

/** Whether `current` is a build the tab should announce as new. */
function isNewer(current: string | null | undefined): current is string {
    if (!current || current === served) return false;
    // A build this tab was already served is the old container answering during
    // a rollover, never an update. Trade-off: a rollback to one is not announced
    // by the poll, but a refused action still recovers from it.
    return !servedHistory().includes(current);
}

/**
 * Ask what is being served now.
 *
 * Every failure path is silent and answers "nothing has changed": this runs on a
 * timer and behind other people's errors, and a check that cannot reach the
 * server must never be the reason a banner appears. A different answer is asked
 * again after `CONFIRM_MS` and only counts if it holds - unless a call has
 * already been refused, which is proof enough.
 */
export async function checkForNewBuild(options: { failed?: boolean } = {}): Promise<boolean> {
    if (options.failed && !refused) {
        refused = true;
        if (moved) for (const listener of listeners) listener();
    }
    if (moved || served === null) return moved;
    asking ??= (async () => {
        try {
            const current = await fetchCurrentBuild();
            if (!isNewer(current)) return false;
            if (!refused) {
                await new Promise((resolve) => setTimeout(resolve, CONFIRM_MS));
                if ((await fetchCurrentBuild()) !== current) return false;
            }
            moved = true;
            noteSkew();
            for (const listener of listeners) listener();
            return true;
        } finally {
            asking = null;
        }
    })();
    return asking;
}
