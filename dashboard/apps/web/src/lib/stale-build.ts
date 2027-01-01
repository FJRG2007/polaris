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

/** What the cover over a page with no styles says. Handed in by the layout: the
 *  script runs before any translation could be loaded. */
export interface RawPageWords {
    readonly message: string;
    readonly reload: string;
}

/**
 * Reload a page whose own scripts or styles never arrived.
 *
 * Everything above runs inside React, and so does every error boundary - which
 * is exactly what is missing when a script the page was served with fails to
 * load, and no boundary ever hears about a stylesheet. While an update rolls
 * over, both dashboards answer and the edge sends each request to either of
 * them: the page can come from the new build and one of its files from the old
 * container, which has never had it.
 *
 * So this is not a component. It is rendered into the document's head as a
 * plain script, and looks twice:
 *
 * - it listens for a `/_next/static` script or stylesheet failing to load;
 * - once the page has loaded, it looks at what arrived. React puts the build's
 *   stylesheets in the head *before* this script, and a script waits for the
 *   stylesheets above it: one that 404s has already failed before anything can
 *   listen for it, and leaves an empty sheet behind (docs/bugs BUG-0523).
 *
 * A page with a stylesheet missing is covered until it is whole again, so nobody
 * is shown raw HTML. It is never reloaded or covered while something on it would
 * be lost (`window.polarisMoveCheck`, `lib/reload-safety`).
 *
 * The first reloads are quick; past `MAX_RELOADS` in two minutes a page missing
 * only a script stops trying, and one missing its styles tries once a minute.
 * Each reload forgets the redirect trail (`lib/redirect-loop`): it is this page
 * asking again, not a redirect (BUG-0524).
 *
 * Written in plain ES5 with no outside references, because it is serialized
 * with `toString` - see `chunkRecoveryScript`.
 */
export function recoverMissingChunks(words?: RawPageWords): void {
    var KEY = "polaris.chunkRecovery";
    var TRAIL = "polaris.hops";
    var SHELL = "polaris-shell-v1";
    var BUILD = "/_next/static/";
    var COVER = "polaris-raw-cover";
    var WINDOW_MS = 120000;
    var MAX_RELOADS = 3;
    var DELAY_MS = 1500;
    var RETRY_MS = 60000;
    var scheduled = false;

    function nothingToLose(): boolean {
        var check = (window as { polarisMoveCheck?: { safe?: () => boolean } }).polarisMoveCheck;
        return !check || typeof check.safe !== "function" || check.safe();
    }

    function reload(): void {
        document.cookie = TRAIL + "=; Path=/; Max-Age=0; SameSite=Lax";
        window.location.reload();
    }

    function cover(): void {
        if (!words || !document.createElement || document.getElementById(COVER)) return;
        var box = document.createElement("div");
        box.id = COVER;
        box.setAttribute("role", "alert");
        box.setAttribute(
            "style",
            "position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;color-scheme:light dark;background:Canvas;color:CanvasText;font:16px system-ui,sans-serif"
        );
        var text = document.createElement("p");
        text.textContent = words.message;
        var button = document.createElement("button");
        button.type = "button";
        button.textContent = words.reload;
        button.setAttribute("style", "padding:8px 20px;font:inherit;cursor:pointer");
        button.onclick = reload;
        box.appendChild(text);
        box.appendChild(button);
        (document.body || document.documentElement).appendChild(box);
    }

    function recover(unstyled: boolean): void {
        if (!nothingToLose()) return;
        if (unstyled) cover();
        if (scheduled) return;
        var now = Date.now();
        var delay = DELAY_MS;
        try {
            var stored = JSON.parse(window.sessionStorage.getItem(KEY) || "[]");
            var recent: number[] = (Array.isArray(stored) ? stored : []).filter(function (at: unknown) {
                return typeof at === "number" && now - at < WINDOW_MS;
            });
            if (recent.length >= MAX_RELOADS) {
                if (!unstyled) return;
                delay = RETRY_MS;
            } else {
                recent.push(now);
                window.sessionStorage.setItem(KEY, JSON.stringify(recent));
            }
        } catch {
            // Nowhere to count the attempts means no guarantee this stops.
            return;
        }
        scheduled = true;
        setTimeout(function () {
            if (nothingToLose()) reload();
            else scheduled = false;
        }, delay);
    }

    /** A stylesheet of the build with no rules is asked for again: an answer
     *  that is not CSS means the page is without it. */
    function checkStyle(link: HTMLLinkElement): void {
        var href = link.href;
        if (!href || href.indexOf(BUILD) === -1) return;
        try {
            if (link.sheet && link.sheet.cssRules.length > 0) return;
        } catch {
            return;
        }
        var broken = function () {
            // A wrong answer the offline worker kept would be served for ever.
            if (window.caches) {
                window.caches
                    .open(SHELL)
                    .then(function (cache) {
                        return cache.delete(href);
                    })
                    .catch(function () {});
            }
            recover(true);
        };
        window.fetch(href, { cache: "reload" }).then(function (answer) {
            var type = answer.headers.get("content-type") || "";
            if (!answer.ok || type.indexOf("text/css") !== 0) broken();
        }, broken);
    }

    function sweep(): void {
        var loaded =
            window.performance && window.performance.getEntriesByType
                ? (window.performance.getEntriesByType("resource") as (PerformanceEntry & {
                      responseStatus?: number;
                  })[])
                : [];
        for (var index = 0; index < loaded.length; index++) {
            var entry = loaded[index]!;
            if (entry.name.indexOf(BUILD) === -1 || entry.name.split("?")[0]!.slice(-3) !== ".js")
                continue;
            if ((entry.responseStatus || 0) >= 400) recover(false);
        }
        var links = document.querySelectorAll
            ? document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')
            : [];
        for (var at = 0; at < links.length; at++) checkStyle(links[at]!);
    }

    window.addEventListener(
        "error",
        function (event) {
            var element = event.target as
                | (Element & { src?: string; href?: string; rel?: string })
                | null;
            if (!element || (element.tagName !== "SCRIPT" && element.tagName !== "LINK")) return;
            var url = element.src || element.href || "";
            if (url.indexOf(BUILD) === -1) return;
            var style = element.tagName === "LINK" && element.rel === "stylesheet";
            // A page that is up keeps a failed script to the new-build banner; a
            // failed stylesheet leaves it raw whenever it happens.
            if (document.readyState === "complete" && !style) return;
            recover(style);
        },
        // Load failures do not bubble; only a listener in the capture phase sees
        // the element that failed.
        true
    );
    if (document.readyState === "complete") sweep();
    else window.addEventListener("load", sweep);
}

/** `recoverMissingChunks` as the source of an inline script. */
export function chunkRecoveryScript(words: RawPageWords): string {
    const data = JSON.stringify(words).replace(/</g, "\\u003c");
    return `(${recoverMissingChunks.toString()})(${data});`;
}
