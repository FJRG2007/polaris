/**
 * Polaris heatmaps: where visitors click and how far they read.
 *
 * Loaded by analytics.js only when the site has switched heatmaps on in Polaris;
 * a tag carrying nothing but its key is enough. It is never part of the base
 * script, so a site that does not use it does not download it.
 *
 * What leaves the page is a handful of counts per page view and nothing else:
 *   - clicks as a cell of a grid (x as a percent of the page's width, y in pixels),
 *   - the hash of where in the page's structure the clicked element sits, with its
 *     tag name - never its text, its value or its attributes,
 *   - how far down the page was scrolled,
 *   - with the site's "mouse movement" switch on, sampled pointer positions on a
 *     coarser grid.
 * They are added up here and sent once, with sendBeacon, when the page is left.
 * Clicks inside `data-polaris-block`, `data-polaris-mask` or `.polaris-no-capture`
 * are not counted at all.
 *
 * Nothing is collected until the page's consent check passes: `polaris.consented`
 * must not be `false`, and when the tag says `data-consent="required"` it must be
 * `true`. It is checked again every second until it is.
 *
 * The same file draws nothing. The preview the dashboard shows is this page in a
 * frame with `?polaris-heatmap=preview`, which only reports its size to the frame
 * around it and records nothing.
 */
(() => {
    "use strict";

    /** Grid sizes. The server stores the same buckets, so they are shared on purpose. */
    const CLICK_ROW = 10;
    const MOVE_COLUMN = 2;
    const MOVE_ROW = 20;
    const SCROLL_STEP = 5;
    const LIMITS = { clicks: 400, moves: 800, targets: 80 };

    /** The window's width as the bucket heatmaps are kept per. */
    function viewportBucket(width) {
        return width < 768 ? "mobile" : width < 1024 ? "tablet" : "desktop";
    }

    const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

    /** A click's cell: whole percent of the page's width, ten-pixel rows. */
    function clickCell(x, y, pageWidth) {
        if (!(pageWidth > 0) || !isFinite(x) || !isFinite(y)) return null;
        return [clamp(Math.floor((x / pageWidth) * 100), 0, 99), clamp(Math.floor(y / CLICK_ROW), 0, 20000)];
    }

    /** A pointer position's cell, on a coarser grid. */
    function moveCell(x, y, pageWidth) {
        if (!(pageWidth > 0) || !isFinite(x) || !isFinite(y)) return null;
        return [
            clamp(Math.floor((x / pageWidth) * 100 / MOVE_COLUMN), 0, 49),
            clamp(Math.floor(y / MOVE_ROW), 0, 10000)
        ];
    }

    /** How deep a view got: the deepest point seen, in steps of five percent (0 to 20). */
    function scrollBucket(percent) {
        return clamp(Math.floor((percent || 0) / SCROLL_STEP), 0, 100 / SCROLL_STEP);
    }

    /** FNV-1a, eight hex digits. Not secret: it only has to tell elements apart. */
    function hash(text) {
        let value = 0x811c9dc5;
        for (let index = 0; index < text.length; index++) {
            value ^= text.charCodeAt(index);
            value = Math.imul(value, 0x01000193) >>> 0;
        }
        return value.toString(16).padStart(8, "0");
    }

    /**
     * Where an element sits in the page's structure, as a short string: the tag, the
     * element's id when it has one, and its place among same-named siblings, from the
     * element up to the body. Text, values and every other attribute stay out.
     */
    function structure(element) {
        const parts = [];
        let node = element;
        for (let depth = 0; node && node.nodeType === 1 && depth < 10; depth++) {
            const tag = node.tagName.toLowerCase();
            if (tag === "html") break;
            let place = 1;
            for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling)
                if (sibling.tagName === node.tagName) place++;
            parts.push(`${tag}${node.id ? `#${String(node.id).slice(0, 40)}` : ""}:${place}`);
            node = node.parentElement;
        }
        return parts.join(">");
    }

    /** Whether the element is somewhere the site asked not to be captured. */
    function withheld(element) {
        try {
            return !!element.closest("[data-polaris-block],[data-polaris-mask],.polaris-no-capture");
        } catch {
            return true;
        }
    }

    /** A page's path against the site's list: exact, or a prefix when it ends in `*`. Empty is every page. */
    function pathAllowed(path, list) {
        if (!Array.isArray(list) || !list.length) return true;
        return list.some((pattern) =>
            typeof pattern === "string" && pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern
        );
    }

    /** What one page view collects, added up. */
    function collector(wantMoves) {
        const clicks = new Map();
        const moves = new Map();
        const targets = new Map();
        let scroll = 0;
        const bump = (map, key, limit) => {
            if (!map.has(key) && map.size >= limit) return;
            map.set(key, (map.get(key) || 0) + 1);
        };
        return {
            click(cell, targetHash, tag) {
                if (!cell) return;
                bump(clicks, `${cell[0]},${cell[1]}`, LIMITS.clicks);
                if (targetHash) bump(targets, `${targetHash},${tag}`, LIMITS.targets);
            },
            move(cell) {
                if (cell && wantMoves) bump(moves, `${cell[0]},${cell[1]}`, LIMITS.moves);
            },
            scrolled(bucket) {
                scroll = Math.max(scroll, bucket);
            },
            /** The beat body for the page view, or null when nothing was done on it. */
            snapshot() {
                const cells = (map) =>
                    [...map].map(([key, count]) => {
                        const [bx, by] = key.split(",").map(Number);
                        return [bx, by, count];
                    });
                return {
                    clicks: cells(clicks),
                    moves: cells(moves),
                    targets: [...targets].map(([key, count]) => {
                        const [id, tag] = key.split(",");
                        return [id, tag, count];
                    }),
                    scroll
                };
            }
        };
    }

    /** Whether the page's consent check lets anything be collected now. */
    function consentGranted(tag) {
        const consented = window.polaris ? window.polaris.consented : undefined;
        const required =
            (tag && tag.getAttribute && tag.getAttribute("data-consent") === "required") ||
            (window.polaris ? window.polaris.consentRequired === true : false);
        return required ? consented === true : consented !== false;
    }

    /** Whether a page is one of the screens the site never collects (a prefix each). */
    function privatePath(path, list) {
        const at = String(path || "").toLowerCase();
        return Array.isArray(list) && list.some((prefix) => at === prefix || at.indexOf(prefix + "/") === 0);
    }

    const helpers = {
        privatePath, viewportBucket, clickCell, moveCell, scrollBucket, hash, structure, pathAllowed, collector, consentGranted
    };
    if (typeof module === "object" && module && module.exports) module.exports = helpers;

    const context = typeof window === "object" ? window.polarisRecorder : null;
    if (!context || !context.options) return;
    const options = context.options;
    const tag = context.tag;
    if (!(tag && tag.hasAttribute("data-heatmaps") ? tag.getAttribute("data-heatmaps") === "true" : options["data-heatmaps"] === true)) return;

    const endpoint = `${context.host}/api/analytics/heatmap`;
    const documentHeight = () => {
        const doc = document.documentElement;
        return Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    };
    const documentWidth = () => Math.max(document.documentElement.scrollWidth, window.innerWidth);

    // The dashboard's preview: report the page's size to the frame around it and
    // record nothing, which is also how the viewer learns the page loaded at all.
    if (/[?&]polaris-heatmap=preview(&|$)/.test(location.search)) {
        if (window.parent === window) return;
        let queued = false;
        const report = () => {
            queued = false;
            try {
                window.parent.postMessage(
                    { polarisHeatmap: 1, width: documentWidth(), height: documentHeight(), path: location.pathname },
                    "*"
                );
            } catch {
                /* the frame is gone */
            }
        };
        const schedule = () => {
            if (queued) return;
            queued = true;
            setTimeout(report, 150);
        };
        schedule();
        addEventListener("load", schedule);
        addEventListener("resize", schedule);
        try {
            new ResizeObserver(schedule).observe(document.documentElement);
        } catch {
            /* resize and load are enough */
        }
        return;
    }

    let page = null;

    function begin() {
        const path = location.pathname;
        if (typeof context.silenced === "function" && context.silenced()) return;
        if (!pathAllowed(path, options["data-heatmap-paths"])) return;
        if (privatePath(path, context.privatePaths)) return;
        page = {
            path,
            startedAt: Date.now(),
            width: window.innerWidth,
            data: collector(options["data-heatmap-moves"] === true)
        };
        measureScroll();
    }

    function measureScroll() {
        if (!page) return;
        const height = documentHeight();
        if (!height) return;
        const seen = ((window.scrollY || document.documentElement.scrollTop || 0) + window.innerHeight) / height;
        page.data.scrolled(scrollBucket(Math.min(100, seen * 100)));
    }

    /** Send the page view being left, once, and forget it. */
    function flush() {
        const done = page;
        page = null;
        if (!done || Date.now() - done.startedAt < 500) return;
        const counts = done.data.snapshot();
        const body = JSON.stringify({
            key: context.key,
            url: done.path,
            viewport: viewportBucket(done.width),
            height: Math.min(documentHeight(), 200000),
            ...counts
        });
        try {
            if (navigator.sendBeacon && navigator.sendBeacon(endpoint, new Blob([body], { type: "application/json" }))) return;
        } catch {
            /* fall through to fetch */
        }
        try {
            fetch(endpoint, {
                method: "POST",
                body,
                headers: { "Content-Type": "application/json" },
                keepalive: true,
                mode: "cors",
                credentials: "omit",
                priority: "low"
            }).catch(() => {});
        } catch {
            /* ignore */
        }
    }

    /** A new page: the one before it is sent, and a new one is collected if it is allowed. */
    function navigated() {
        if (page && page.path === location.pathname) return;
        flush();
        if (consentGranted(tag)) begin();
    }

    function start() {
        try {
            begin();
            addEventListener(
                "click",
                (event) => {
                    try {
                        if (!page) return;
                        const target = event.target instanceof Element ? event.target : null;
                        if (!target || withheld(target)) return;
                        const cell = clickCell(event.pageX, event.pageY, documentWidth());
                        page.data.click(cell, hash(structure(target)), target.tagName.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 16));
                    } catch {
                        /* a click that cannot be counted is not an error on the page */
                    }
                },
                true
            );
            let lastMove = 0;
            if (options["data-heatmap-moves"] === true)
                addEventListener(
                    "mousemove",
                    (event) => {
                        const now = Date.now();
                        if (!page || now - lastMove < 200) return;
                        lastMove = now;
                        page.data.move(moveCell(event.pageX, event.pageY, documentWidth()));
                    },
                    { passive: true }
                );
            let queued = false;
            addEventListener(
                "scroll",
                () => {
                    if (queued) return;
                    queued = true;
                    requestAnimationFrame(() => {
                        queued = false;
                        measureScroll();
                    });
                },
                { passive: true }
            );
            addEventListener("pagehide", flush);
            addEventListener("visibilitychange", () => {
                if (document.visibilityState === "hidden") flush();
                else navigated();
            });
            addEventListener("popstate", () => setTimeout(navigated, 0));
            for (const method of ["pushState", "replaceState"]) {
                const original = history[method];
                if (typeof original !== "function") continue;
                history[method] = function patched(...args) {
                    const result = original.apply(this, args);
                    setTimeout(navigated, 0);
                    return result;
                };
            }
        } catch {
            /* heatmaps are an extra: never an error on somebody's page */
        }
    }

    // Held until the page's consent check passes, looked at once a second.
    if (consentGranted(tag)) start();
    else {
        const wait = setInterval(() => {
            if (!consentGranted(tag)) return;
            clearInterval(wait);
            start();
        }, 1000);
    }
})();
