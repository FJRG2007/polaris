/**
 * The failures that mean "this tab is running yesterday's build".
 *
 * A deploy replaces the JavaScript, the CSS chunks and the ids Next mints for
 * server actions. A tab that was already open keeps the old ones, so the next
 * thing it asks for is answered by a server that has never heard of it:
 * `Server Action "60b910..." was not found on the server`, or a chunk that 404s.
 *
 * None of it is a bug in the page, and none of it can be retried away - the id
 * the browser is holding does not exist any more, so pressing Try again produces
 * the identical failure forever. The only cure is fetching the new build, which
 * is a reload, and it is one the page can do by itself.
 *
 * Pure and client-safe on purpose: the error boundaries import it, and they run
 * in the browser.
 */

/** How many of the patterns below are the server-action ones, which lead the list. */
const ACTION_PATTERNS = 2;

/** What Next and the bundler say when the build underneath has moved on. */
const STALE_BUILD_PATTERNS: readonly RegExp[] = [
    // A server action id from a build that is no longer deployed.
    /server action .*(?:was not found|not found on the server)/i,
    /failed to find server action/i,
    // A code-split chunk that was replaced. Webpack and Turbopack word it
    // differently, and a stylesheet fails differently again.
    /loading chunk [\w-]+ failed/i,
    /loading css chunk/i,
    /(?:error|failed to fetch) .*dynamically imported module/i
];

/**
 * Whether this failure is the old-build one.
 *
 * Deliberately narrow. Reloading is not free - it costs whatever was typed into
 * the page - so anything that might be a real fault in the code has to reach the
 * boundary and be read, not be answered with a refresh that hides it.
 */
export function isStaleBuildError(
    error: { name?: string; message?: string } | null | undefined
): boolean {
    if (!error) return false;
    if (error.name === "ChunkLoadError") return true;
    const message = error.message ?? "";
    return STALE_BUILD_PATTERNS.some((pattern) => pattern.test(message));
}

/** Where the tab remembers that it has already tried this. Session storage, so it
 *  survives the reload it is guarding and dies with the tab. */
const RELOADED_KEY = "polaris.staleBuildReloadedAt";

/** How long a reload counts as "just tried". Long enough to cover the reload and
 *  the render after it, short enough that a genuine second deploy an hour later
 *  is still recovered from by itself. */
const RELOAD_COOLDOWN_MS = 30_000;

/**
 * Reload once to pick up the new build, and report whether it was done.
 *
 * False means the tab has already reloaded for this and the failure survived it -
 * which is no longer "an old tab" but something the reader has to be told about,
 * so the boundary stops and shows it rather than reloading in a loop.
 */
export function reloadForNewBuild(): boolean {
    try {
        const last = Number(window.sessionStorage.getItem(RELOADED_KEY) ?? "0");
        if (Number.isFinite(last) && Date.now() - last < RELOAD_COOLDOWN_MS) return false;
        window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch {
        // Storage can be denied outright. Without somewhere to remember the
        // attempt there is no way to guarantee this does not loop, so the tab is
        // left showing the message instead.
        return false;
    }
    window.location.reload();
    return true;
}

/** The two families of stale-build failure, which deserve different trust. */
export type StaleBuildKind = "action" | "chunk";

/**
 * Which family a failure belongs to, or null when it is not one.
 *
 * A server action id the server has never heard of only happens across a
 * deploy. A chunk that failed to load also happens on a dropped connection, a
 * proxy hiccup or an aborted prefetch, so on its own it proves nothing about the
 * build and has to be confirmed by asking what is being served.
 */
export function staleBuildKind(
    error: { name?: string; message?: string } | null | undefined
): StaleBuildKind | null {
    if (!isStaleBuildError(error)) return null;
    const message = error?.message ?? "";
    const actions = STALE_BUILD_PATTERNS.slice(0, ACTION_PATTERNS);
    return actions.some((pattern) => pattern.test(message)) ? "action" : "chunk";
}

/**
 * What a stale-looking failure actually was.
 *
 * - "updated": the deployment really moved on - an action id was refused, or the
 *   server answers with a build other than the one this document was given.
 * - "transient": the same build is still served, or nothing could be learned
 *   (the check failed, the build carries no stamp). A blip, not an update - and
 *   never announced as one.
 */
export type StaleVerdict = "updated" | "transient";

export function decideStaleRecovery(
    kind: StaleBuildKind,
    served: string | null,
    current: string | null | undefined
): StaleVerdict {
    if (kind === "action") return "updated";
    return served && current && served !== current ? "updated" : "transient";
}

/** Where the tab remembers the recovery reloads it has spent, per target. */
const RECOVERY_KEY = "polaris.staleBuildReload";

/** The least time between two recovery reloads for the same target. */
const RECOVERY_GAP_MS = 10_000;

/**
 * Claim one recovery reload toward `target`, at most `limit` times.
 *
 * The target is the build being moved to, so a second deploy later gets its own
 * budget, while a reload that keeps landing on the same failure stops after the
 * limit instead of looping. A few tries for a real update cover the rollover
 * window, where a reload can still be answered by the old container. False when
 * storage is refused: with nowhere to keep the count there is no loop guard.
 */
export function claimStaleReload(target: string, limit: number, now: number = Date.now()): boolean {
    try {
        const storage = window.sessionStorage;
        let record: { target?: unknown; count?: unknown; at?: unknown } = {};
        try {
            record = JSON.parse(storage.getItem(RECOVERY_KEY) ?? "{}") ?? {};
        } catch {
            record = {};
        }
        const same = record.target === target;
        const count = same && typeof record.count === "number" ? record.count : 0;
        const at = same && typeof record.at === "number" ? record.at : 0;
        if (same && (count >= limit || now - at < RECOVERY_GAP_MS)) return false;
        storage.setItem(RECOVERY_KEY, JSON.stringify({ target, count: count + 1, at: now }));
        return true;
    } catch {
        return false;
    }
}

/**
 * Reload a page whose own scripts never arrived.
 *
 * Everything above runs inside React, and so does every error boundary - which
 * is exactly what is missing when a script the page was served with fails to
 * load. While an update rolls over, both dashboards answer and the edge sends
 * each request to either of them: the page can come from the new build and one
 * of its chunks from the old container, which has never had it. The page then
 * stays as the server drew it - labels, menus, and a skeleton for every value -
 * with nothing running to fetch them, until somebody reloads by hand.
 *
 * So this is not a component. It is rendered into the document's head as a
 * plain script, listens for a `/_next/static` script or stylesheet failing to
 * load, and reloads after a pause long enough for the rollover to finish. Only
 * while the document is still loading: a chunk that fails after that belongs to
 * a page that is up and may have something typed into it, and the banner in
 * `new-build` offers that reload instead of doing it.
 *
 * Bounded by its own count in session storage, so a build that is genuinely
 * missing a file is a page that stops trying, not a page that reloads forever.
 * Written in plain ES5 with no outside references, because it is serialized
 * with `toString` - see `CHUNK_RECOVERY_SCRIPT`.
 */
export function recoverMissingChunks(): void {
    var KEY = "polaris.chunkRecovery";
    var WINDOW_MS = 120000;
    var MAX_RELOADS = 3;
    var DELAY_MS = 1500;
    var scheduled = false;
    window.addEventListener(
        "error",
        function (event) {
            var element = event.target as (Element & { src?: string; href?: string }) | null;
            if (scheduled || document.readyState === "complete" || !element) return;
            if (element.tagName !== "SCRIPT" && element.tagName !== "LINK") return;
            var url = element.src || element.href || "";
            if (url.indexOf("/_next/static/") === -1) return;
            var now = Date.now();
            var recent: number[];
            try {
                var stored = JSON.parse(window.sessionStorage.getItem(KEY) || "[]");
                recent = (Array.isArray(stored) ? stored : []).filter(function (at: unknown) {
                    return typeof at === "number" && now - at < WINDOW_MS;
                });
                if (recent.length >= MAX_RELOADS) return;
                recent.push(now);
                window.sessionStorage.setItem(KEY, JSON.stringify(recent));
            } catch {
                // Nowhere to count the attempts means no guarantee this stops.
                return;
            }
            scheduled = true;
            setTimeout(function () {
                window.location.reload();
            }, DELAY_MS);
        },
        // Load failures do not bubble; only a listener in the capture phase sees
        // the element that failed.
        true
    );
}

/** `recoverMissingChunks` as the source of an inline script. */
export const CHUNK_RECOVERY_SCRIPT = `(${recoverMissingChunks.toString()})();`;
