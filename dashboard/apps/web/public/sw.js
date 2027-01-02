/*
 * Polaris' service worker, and deliberately a small one.
 *
 * It exists for the installed app: when Polaris cannot be reached - the machine is
 * off, the laptop is on another network - a window that opens onto a browser
 * error page reads as a broken app. So a page load that fails, or that a gateway
 * or tunnel answers on behalf of a Polaris it cannot reach, is answered with a
 * short page saying Polaris is not reachable, and nothing else is touched.
 *
 * Every request, page loads included, goes to the network as it always has: a
 * stored copy of a screen or a redirect is how a tab shows yesterday's state,
 * and the login handoff in particular must never be replayed.
 *
 * The one exception is the app's own screens, so Polaris opens with no network
 * at all, like a messenger: a page of the signed-in app that loaded is kept, and
 * used only when the network cannot answer for it - never in place of an answer.
 * A page never opened here falls back to the nearest one above it that was (a
 * note to the notes list), and only then to the offline page. The build's own
 * scripts and styles it needs are kept with it (their names change with every
 * build, so a kept one is never stale). No API answer is ever kept, nor a
 * redirect, nor a public page but a linked device's own screen (`KEPT_PAGES`),
 * nor the Vault or the PIN screen; an app behind the
 * PIN is dropped from here by the page (`offline-shell`), so the lock cannot be
 * walked around offline. The kept pages are bounded (`PAGES_KEPT`, oldest out
 * first) and the whole shell is deleted when the account signs out or changes
 * (`account-switch`), so it never shows one account's page to another.
 */

/* Named after the offline page's contents (a test holds the two together): the
 * page is cached when the worker installs, and a browser installs a worker again
 * only when this file's own bytes change, so an offline page changed alone would
 * never reach a device that already has the old one. */
const CACHE = "polaris-offline-dc8b80bf";
const OFFLINE = "/offline.html";
/* Read by `account-switch`, which deletes it on sign-out and account changes. */
const SHELL = "polaris-shell-v1";
/* Written only by the page (`chat/media-download`), read here when the network
 * cannot answer for an attachment; deleted with the shell on sign-out. */
const MEDIA = "polaris-chat-media";

/* The signed-in app's top-level sections whose pages are kept for offline use:
 * the `(app)` route group, less the Vault (secrets) and the PIN screen. A test
 * holds this list to the route group, so a new app is not silently left out. */
const KEPT_SECTIONS = [
    "account",
    "admin",
    "analytics",
    "announcements",
    "apps",
    "automations",
    "calendar",
    "chat",
    "crm",
    "drive",
    "game-servers",
    "games",
    "home",
    "mail",
    "mail-server",
    "notes",
    "office",
    "places",
    "polar",
    "remote-desktops",
    "router",
    "status-pages",
    "finance",
    "firewall",
    "hospitality",
    "tasks",
    "telemetry",
    "terminals",
    "tools",
    "translate",
    "vpn",
    "watch",
    "x",
    "year"
];
/* Pages outside the signed-in app kept the same way, by their exact address: the
 * screen a linked till, handheld or kitchen display is left open on, so one that
 * reloads while the server is down still opens its work (and its own queue sends
 * what it took when the server is back). Never what is under it: a receipt's
 * address (`/hospitality-link/r/<token>`) is a guest's, not the device's. */
const KEPT_PAGES = ["/hospitality-link"];
/* How many pages are kept at most; the least recently loaded go first. */
const PAGES_KEPT = 80;

function isKeptPage(url) {
    if (KEPT_PAGES.includes(url.pathname)) return true;
    const section = url.pathname.split("/")[1] || "";
    return KEPT_SECTIONS.includes(section);
}

function keepable(answer) {
    const type = (answer.headers.get("content-type") || "").toLowerCase();
    return answer.ok && !answer.redirected && answer.type === "basic" && type.includes("text/html");
}

/* The same rule as `isGatewayFailure` in `@polaris/core/instance-fallback`: a page
   the edge guard wrote (its browser check, its block page) is an answer, shown as
   it stands, never the offline page. */
function isGatewayFailure(answer) {
    if (answer.headers.get("x-polaris-guard-answer")) return false;
    const status = answer.status;
    return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530);
}

/** How long a navigation that found no network waits before asking once more:
 *  long enough for a phone to change from Wi-Fi to mobile data, or a relay to
 *  come back from a hiccup. */
const RETRY_NAVIGATION_MS = 1200;

/** The page asked again after a network error, then the offline page. */
function askAgain(request, onAnswer) {
    return new Promise((resolve) => setTimeout(resolve, RETRY_NAVIGATION_MS))
        .then(() => fetch(request))
        .then(onAnswer)
        .catch(() => offlinePage());
}

function offlinePage(answer) {
    return caches
        .match(OFFLINE)
        .then(
            (page) => page || answer || new Response("Polaris is not reachable.", { status: 503 })
        );
}

/** Keeps the newest few hundred build files: every update brings new names, and
 *  the old ones would otherwise pile up forever. */
function trimStatic(cache) {
    return cache.keys().then((keys) => {
        const files = keys.filter((key) => new URL(key.url).pathname.startsWith("/_next/static/"));
        return Promise.all(
            files.slice(0, Math.max(0, files.length - 400)).map((key) => cache.delete(key))
        );
    });
}

/** Keeps the most recently loaded pages: a page is put back last every time
 *  it loads, so the first ones listed are the ones not opened for longest. */
function trimPages(cache) {
    return cache.keys().then((keys) => {
        const pages = keys.filter((key) => !new URL(key.url).pathname.startsWith("/_next/static/"));
        return Promise.all(
            pages.slice(0, Math.max(0, pages.length - PAGES_KEPT)).map((key) => cache.delete(key))
        );
    });
}

function keepPage(path, copy) {
    return caches
        .open(SHELL)
        .then((cache) =>
            cache
                .delete(path)
                .then(() => cache.put(path, copy))
                .then(() => trimPages(cache))
        )
        .catch(() => undefined);
}

/* The build's stylesheets and scripts a kept page loads as it opens: its
 * `<link rel="stylesheet">` and `<script src>` tags. A preload or prefetch hint,
 * and a `nomodule` script, are left out, since the browser may never have
 * fetched them. */
const BUILD_FILE =
    /<(?:link\b[^>]*\brel="stylesheet"[^>]*\bhref|script\b(?![^>]*\bnomodule\b)[^>]*\bsrc)="(\/_next\/static\/[^"?#]+)/gi;

/** Whether every script and style a kept page loads is still kept. A page from a
 *  build whose files were trimmed since draws as a bare icon with no styles and
 *  nothing that responds, which is worse than the offline page. */
function whole(cache, page) {
    const copy = page.clone();
    if (typeof copy.text !== "function") return Promise.resolve(true);
    return copy
        .text()
        .then((html) => {
            const files = [...new Set(Array.from(html.matchAll(BUILD_FILE), (match) => match[1]))];
            return Promise.all(files.map((file) => cache.match(file, { ignoreSearch: true })));
        })
        .then((found) => found.every(Boolean))
        .catch(() => false);
}

/** The page as it last loaded here, else the nearest page above it that did
 *  (never above its own section), else the offline page. A kept page missing
 *  any of its build's files is passed over. */
function keptPage(url, answer, otherwise = () => offlinePage(answer)) {
    const parts = url.pathname.split("/").filter(Boolean);
    const paths = parts.map((_, at) => "/" + parts.slice(0, parts.length - at).join("/"));
    return caches
        .open(SHELL)
        .then((cache) =>
            paths.reduce(
                (found, path) =>
                    found.then(
                        (kept) =>
                            kept ||
                            cache
                                .match(path)
                                .then((page) =>
                                    page
                                        ? whole(cache, page).then((ok) => (ok ? page : undefined))
                                        : undefined
                                )
                    ),
                Promise.resolve(undefined)
            )
        )
        .then((kept) => kept || otherwise());
}

/* The pages a page may ask to have kept before they were ever opened here: the
 * desktop app's own settings (Settings > This app) and its device plugins, which
 * read from the app rather than the network once drawn, so every one opens
 * offline - one opened offline is a full navigation, answered from here. And a
 * linked device's screen, which asks on the load that first registered this
 * worker, a load the worker did not see. */
const WARMABLE = /^\/(?:account\/(?:app\/[a-z]{1,20}|plugins|addons)|hospitality-link)$/;
const WARM_MOST = 16;

/** Loads and keeps each path not kept yet, one at a time. */
function warmPages(paths) {
    return caches.open(SHELL).then((cache) =>
        paths.reduce(
            (done, path) =>
                done.then(() =>
                    cache.match(path).then((kept) =>
                        kept
                            ? undefined
                            : fetch(self.location.origin + path, { credentials: "same-origin" })
                                  .then((answer) =>
                                      keepable(answer) ? keepPage(path, answer) : undefined
                                  )
                                  .catch(() => undefined)
                    )
                ),
            Promise.resolve()
        )
    );
}

self.addEventListener("message", (event) => {
    const data = event.data;
    // A tab asking whether this worker answers encrypted Drive streams before it plays one.
    if (data && data.type === "polaris:e2ee-ping" && event.ports[0]) {
        event.ports[0].postMessage("polaris:e2ee-pong");
        return;
    }
    if (!data || data.type !== "keep-pages" || !Array.isArray(data.paths)) return;
    const paths = data.paths
        .filter((path) => typeof path === "string" && WARMABLE.test(path))
        .slice(0, WARM_MOST);
    const work = warmPages(paths).catch(() => undefined);
    if (typeof event.waitUntil === "function") event.waitUntil(work);
});

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((names) =>
                Promise.all(
                    names
                        .filter((name) => name !== CACHE && name !== SHELL && name !== MEDIA)
                        .map((name) => caches.delete(name))
                )
            )
            .then(() => self.clients.claim())
    );
});

const E2EE_STREAM = "/__polaris/e2ee-stream/";
/** How long a tab gets to open a range before the media element is told it failed. */
const E2EE_ANSWER_MS = 60_000;

async function e2eeRange(event, token) {
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    if (!client || !/^[0-9a-f-]{36}$/i.test(token)) return new Response(null, { status: 404 });
    const channel = new MessageChannel();
    const answer = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), E2EE_ANSWER_MS);
        channel.port1.onmessage = (message) => {
            clearTimeout(timer);
            resolve(message.data);
        };
    });
    client.postMessage(
        { type: "polaris:e2ee-range", token, range: event.request.headers.get("range") },
        [channel.port2]
    );
    const data = await answer;
    if (!data || typeof data.status !== "number") return new Response(null, { status: 504 });
    return new Response(data.body, { status: data.status, headers: data.headers });
}

self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin || event.request.method !== "GET") return;
    // An encrypted Drive file being played (docs/drive-e2ee-proposal.md 3.4):
    // the tab that opened it holds the key, so the range is asked of that tab,
    // which fetches and opens only the sealed chunks it needs. Nothing is kept.
    if (url.pathname.startsWith(E2EE_STREAM)) {
        event.respondWith(e2eeRange(event, url.pathname.slice(E2EE_STREAM.length)));
        return;
    }
    // A build's scripts and styles, kept with the pages that use them: their
    // names are content hashes, so the kept copy is the same file.
    if (url.pathname.startsWith("/_next/static/")) {
        event.respondWith(
            caches.open(SHELL).then((cache) =>
                cache.match(event.request).then(
                    (kept) =>
                        kept ||
                        fetch(event.request).then((answer) => {
                            if (answer.ok && answer.type === "basic") {
                                cache
                                    .put(event.request, answer.clone())
                                    .then(() => trimStatic(cache))
                                    .catch(() => undefined);
                            }
                            return answer;
                        })
                )
            )
        );
        return;
    }
    // An attachment fetched ahead for offline reading: the network first, always,
    // and the copy only when it cannot answer. A ranged request (a video being
    // streamed) is left to the browser.
    const ranged = event.request.headers && event.request.headers.get("range");
    if (url.pathname.startsWith("/api/chat/attachments/") && !ranged) {
        event.respondWith(
            fetch(event.request).catch((failure) =>
                caches
                    .open(MEDIA)
                    .then((cache) => cache.match(url.origin + url.pathname, { ignoreSearch: true }))
                    .then((kept) => {
                        if (kept) return kept;
                        throw failure;
                    })
            )
        );
        return;
    }
    if (event.request.mode !== "navigate") return;
    if (isKeptPage(url)) {
        const answered = (answer) => {
            if (keepable(answer)) {
                keepPage(url.pathname, answer.clone());
                return answer;
            }
            return isGatewayFailure(answer) ? keptPage(url, answer) : answer;
        };
        event.respondWith(
            fetch(event.request)
                .then(answered)
                // A kept copy is shown at once; only with none is it asked again.
                .catch(() => keptPage(url, undefined, () => askAgain(event.request, answered)))
        );
        return;
    }
    const answered = (answer) => (isGatewayFailure(answer) ? offlinePage(answer) : answer);
    event.respondWith(
        fetch(event.request)
            .then(answered)
            .catch(() => askAgain(event.request, answered))
    );
});

/*
 * A notice drawn through here - one with buttons, like a message's "Mark as
 * read". A press on a button makes the request the page put on it, which works
 * with no Polaris tab open at all; a button that names a page instead (an agent's
 * "Reply") opens it; a press on the notice brings a Polaris window forward on
 * the page it names, or opens one. A device that draws no buttons only
 * ever has the last, so every notice with buttons also names its page.
 */
self.addEventListener("notificationclick", (event) => {
    const notice = event.notification;
    const data = notice.data || {};
    notice.close();
    const href = inAppPath(data.href);

    const pressed = (Array.isArray(data.actions) ? data.actions : []).find(
        (one) => one && one.id === event.action
    );
    if (pressed) {
        const opens = inAppPath(pressed.href);
        if (opens && !pressed.request) {
            event.waitUntil(openOn(opens));
            return;
        }
        const request = pressed.request || {};
        // Only a request back to this Polaris's own API; anything else opens
        // the notice's page, where the reader can answer it there.
        if (typeof request.url !== "string" || !request.url.startsWith("/api/")) {
            event.waitUntil(openOn(href));
            return;
        }
        event.waitUntil(
            fetch(request.url, {
                method: "POST",
                credentials: "same-origin",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(request.body ?? null)
            })
                .then((answer) => refused(answer))
                .catch(() => true)
                // A press that did not land opens the notice's page, where the
                // reader can see why and try again, instead of failing unseen.
                .then((failed) => (failed && href ? openOn(href) : undefined))
        );
        return;
    }
    event.waitUntil(openOn(href));
});

/** A path on this Polaris, or null: never another origin, never `//host`. */
function inAppPath(value) {
    return typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
        ? value
        : null;
}

/** Whether a button's request was turned down: a failed status, or an action
 *  route's `{ value: { error } }`. */
function refused(answer) {
    if (!answer.ok) return Promise.resolve(true);
    const type = (answer.headers && answer.headers.get && answer.headers.get("content-type")) || "";
    if (!type.includes("application/json")) return Promise.resolve(false);
    return answer
        .json()
        .then((json) => Boolean(json && (json.error || (json.value && json.value.error))))
        .catch(() => false);
}

function openOn(href) {
    return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
        const target = windows.find((one) => one.focused) || windows[0];
        if (!target) return self.clients.openWindow(href || "/");
        return target.focus().then((focused) => {
            if (href) (focused || target).postMessage({ kind: "polaris-notice-open", href });
        });
    });
}

/*
 * Web Push: a notice from Polaris with every tab closed. The payload is what
 * `pushBody` in lib/notifications/web-push.ts writes. Its buttons carry the
 * same `{ id, request }` as a notice a page draws, so the one click handler
 * above answers both - an agent's permission prompt included, with no tab open.
 */

/** How many buttons this device draws on a notification; two where it does not say. */
function maxActions() {
    const most = typeof Notification !== "undefined" ? Notification.maxActions : undefined;
    return typeof most === "number" && most > 0 ? most : 2;
}

self.addEventListener("push", (event) => {
    let notice = {};
    try {
        notice = event.data ? event.data.json() : {};
    } catch {
        notice = {};
    }
    const title = typeof notice.title === "string" && notice.title ? notice.title : "Polaris";
    const buttons = (Array.isArray(notice.actions) ? notice.actions : [])
        .filter((one) => one && typeof one.action === "string" && typeof one.title === "string")
        .slice(0, maxActions());
    const options = {
        body: typeof notice.body === "string" ? notice.body : "",
        icon: "/polaris-mark-192.png",
        badge: "/polaris-mark-192.png",
        tag: typeof notice.tag === "string" ? notice.tag : undefined,
        renotify: typeof notice.tag === "string",
        requireInteraction: notice.requireInteraction === true,
        actions: buttons.map((one) => ({ action: one.action, title: one.title })),
        data: {
            href: typeof notice.href === "string" ? notice.href : "/",
            actions: buttons.map((one) => ({
                id: one.action,
                request: one.request || null,
                href: inAppPath(one.href)
            }))
        }
    };
    event.waitUntil(
        Promise.all([self.registration.showNotification(title, options), badgeIcon(notice.waiting)])
    );
});

/** The count on the installed app's icon, kept right with every window closed.
 *  Nothing where the browser has no badge, or the push carries no count. */
function badgeIcon(waiting) {
    const badging = self.navigator;
    if (!badging || !badging.setAppBadge || !Number.isInteger(waiting) || waiting < 0)
        return Promise.resolve();
    const done = waiting > 0 ? badging.setAppBadge(waiting) : badging.clearAppBadge();
    return done.catch(() => undefined);
}
