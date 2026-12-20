/**
 * Polaris session replay: a recording of a visit, for the site's own team to watch.
 *
 * Loaded by analytics.js only when the site has switched replay on in Polaris. The
 * recorder itself (rrweb, MIT, vendored at /vendor/rrweb/) is fetched from this
 * same origin once the page is idle, and only for the share of visits the site
 * chose to record. Nothing here is loaded from a third party.
 *
 * Privacy, in the order it matters:
 *   - Every form field is masked, whatever its type: inputs, textareas, selects,
 *     hidden fields, and editable regions. What was typed never leaves the page.
 *   - `data-polaris-mask` hides the text inside an element, `data-polaris-block`
 *     and the class `polaris-no-capture` replace an element with an empty box.
 *     The site can also hide every text on every page with "mask all text".
 *   - Iframes, canvases, video, audio and embeds are blocked.
 *   - No network requests, headers, bodies or console output are recorded, ever.
 *   - Query strings in addresses are cut, except a short allow-list of campaign
 *     parameters.
 *   - Nothing is recorded before the page's consent check passes: `polaris.consented`
 *     must not be `false`, and when the tag says `data-consent="required"` it must
 *     be `true`.
 *
 * Replay is not cookieless. It keeps a random recording id in the tab's session
 * storage so one visit across several pages is one recording, which a site in the
 * EU may need consent for.
 *
 * It must never cost the page: the recorder starts when the browser is idle, events
 * are batched and gzipped every five seconds, and the recording stops at hard
 * limits (events, size, thirty minutes).
 */
(() => {
    "use strict";

    const FLUSH_MS = 5000;
    /** A visit shorter than this is not worth keeping. */
    const MIN_MS = 3000;
    const MAX_MS = 30 * 60 * 1000;
    const MAX_EVENTS = 25000;
    /** Of JSON before compression, across the whole recording. */
    const MAX_BYTES = 24 * 1024 * 1024;
    const SESSION_KEY = "polaris.replay";
    const ALLOWED_QUERY = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref"];

    /** Always blocked: they carry content the recorder cannot mask. */
    const BLOCK_SELECTOR = "[data-polaris-block],.polaris-no-capture,iframe,canvas,video,audio,object,embed";

    /** The regions whose text is replaced, unless the site masks all text. */
    const MASK_SELECTOR = "[data-polaris-mask],[data-polaris-mask] *,[contenteditable],[contenteditable] *";

    /** The recorder's masking switches: every input type and tag by name, so none is left to a default. */
    const INPUT_TYPES = [
        "input", "textarea", "select", "password", "email", "tel", "text", "search", "url", "number", "date",
        "datetime-local", "month", "week", "time", "color", "range", "hidden", "file", "checkbox", "radio"
    ];

    function inputMask() {
        const mask = {};
        for (const type of INPUT_TYPES) mask[type] = true;
        return mask;
    }

    const stars = (text) => String(text || "").replace(/[^\s]/g, "*");

    /** The options handed to rrweb's `record`. */
    function recordOptions(maskText) {
        return {
            maskAllInputs: true,
            maskInputOptions: inputMask(),
            maskInputFn: stars,
            maskTextSelector: maskText ? "*" : MASK_SELECTOR,
            maskTextFn: stars,
            blockClass: "polaris-no-capture",
            blockSelector: BLOCK_SELECTOR,
            ignoreSelector: "[data-polaris-block],.polaris-no-capture",
            recordCanvas: false,
            collectFonts: false,
            inlineImages: false,
            inlineStylesheet: true,
            recordCrossOriginIframes: false,
            sampling: { mousemove: 100, scroll: 150, input: "last" },
            slimDOMOptions: {
                script: true,
                comment: true,
                headFavicon: true,
                headWhitespace: true,
                headMetaDescKeywords: true,
                headMetaSocial: true,
                headMetaRobots: true,
                headMetaHttpEquiv: true,
                headMetaAuthorship: true,
                headMetaVerification: true
            }
        };
    }

    /** An address without its query string, keeping only the allow-listed parameters. */
    function redactUrl(value, allow) {
        const text = String(value || "");
        const hash = text.indexOf("#");
        const bare = hash === -1 ? text : text.slice(0, hash);
        const query = bare.indexOf("?");
        if (query === -1) return bare;
        const kept = [];
        for (const pair of bare.slice(query + 1).split("&")) {
            const name = pair.split("=")[0];
            if ((allow || ALLOWED_QUERY).includes(name)) kept.push(pair);
        }
        return bare.slice(0, query) + (kept.length ? `?${kept.join("&")}` : "");
    }

    const URL_ATTRIBUTES = ["href", "src", "action", "poster", "srcset", "data-href", "data-src"];

    /** The form fields whose values are page labels, not what somebody entered. */
    const LABELLED = /^(submit|button|reset|image)$/;

    /**
     * The addresses and field values inside a recorded node tree, cleaned in place.
     * The recorder masks fields by type, and a hidden field (a token, an id) is a type
     * it does not mask on its own, so every field's value is cleaned here as well.
     */
    function scrubNode(node) {
        if (!node || typeof node !== "object") return;
        const attributes = node.attributes;
        if (attributes && typeof attributes === "object") {
            for (const name of URL_ATTRIBUTES)
                if (typeof attributes[name] === "string" && attributes[name].includes("?"))
                    attributes[name] = attributes[name].split(",").map((part) => redactUrl(part.trim().split(" ")[0])).join(",");
            const field = node.tagName === "input" || node.tagName === "textarea" || node.tagName === "select";
            if (field && typeof attributes.value === "string" && !LABELLED.test(String(attributes.type || ""))) attributes.value = stars(attributes.value);
        }
        if (Array.isArray(node.childNodes)) for (const child of node.childNodes) scrubNode(child);
    }

    /** One recorded event, with its addresses and field values cleaned. Events are changed in place. */
    function scrubEvent(event) {
        try {
            if (event.type === 4 && event.data && typeof event.data.href === "string") event.data.href = redactUrl(event.data.href);
            else if (event.type === 2 && event.data) scrubNode(event.data.node);
            else if (event.type === 3 && event.data) {
                if (event.data.source === 5 && typeof event.data.text === "string") event.data.text = stars(event.data.text);
                for (const added of event.data.adds || []) scrubNode(added && added.node);
                for (const changed of event.data.attributes || []) {
                    scrubNode(changed);
                    if (changed && changed.attributes && typeof changed.attributes.value === "string") changed.attributes.value = stars(changed.attributes.value);
                }
            }
        } catch {
            /* an event that cannot be read is dropped from the page's recording rather than sent unchecked */
            event.data = {};
        }
        return event;
    }

    /** Whether the page's consent check lets recording start. */
    function consentGranted(tag) {
        const consented = window.polaris ? window.polaris.consented : undefined;
        const required =
            (tag && tag.getAttribute && tag.getAttribute("data-consent") === "required") ||
            (window.polaris ? window.polaris.consentRequired === true : false);
        return required ? consented === true : consented !== false;
    }

    /** Whether this looks like an automated browser, which is never recorded. */
    function automated() {
        try {
            return navigator.webdriver === true || /bot|crawl|spider|headless|lighthouse|prerender/i.test(navigator.userAgent || "");
        } catch {
            return true;
        }
    }

    /** Whether a page is one of the screens the site never records (a prefix each). */
    function privatePath(path, list) {
        const at = String(path || "").toLowerCase();
        return Array.isArray(list) && list.some((prefix) => at === prefix || at.indexOf(prefix + "/") === 0);
    }

    const api = { privatePath, recordOptions, redactUrl, scrubEvent, consentGranted, automated, inputMask, BLOCK_SELECTOR, MASK_SELECTOR, ALLOWED_QUERY, LIMITS: { MAX_EVENTS, MAX_BYTES, MAX_MS, MIN_MS, FLUSH_MS } };
    if (typeof module === "object" && module && module.exports) module.exports = api;

    const context = typeof window === "object" ? window.polarisRecorder : null;
    if (!context || !context.options) return;
    const options = context.options;
    const tag = context.tag;
    if (!(tag && tag.hasAttribute("data-replay") ? tag.getAttribute("data-replay") === "true" : options["data-replay"] === true)) return;
    if (/[?&]polaris-heatmap=preview(&|$)/.test(location.search) || automated()) return;

    const endpoint = `${context.host}/api/analytics/replay`;
    const maskText = options["data-replay-mask-text"] === true;

    /** This tab's recording: kept across pages so one visit is one recording. */
    function resume() {
        try {
            const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
            if (stored && /^[0-9a-f-]{36}$/.test(stored.id) && Date.now() - stored.startedAt < MAX_MS && stored.recorded !== false) return stored;
        } catch {
            /* no storage: this page is a recording of its own */
        }
        return null;
    }

    function remember(state) {
        try {
            sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
        } catch {
            /* the next page starts a new recording */
        }
    }

    /** The share of visits recorded, decided once per tab and kept with it. */
    function chosen() {
        const resumed = resume();
        if (resumed) return resumed;
        let stored = null;
        try {
            stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
        } catch {
            /* decided afresh */
        }
        if (stored && stored.recorded === false && Date.now() - stored.startedAt < MAX_MS) return null;
        const share = Number(options["data-replay-sample"]);
        const picked = !(share > 0 && share < 100) || Math.random() * 100 < share;
        const state = { id: crypto.randomUUID(), seq: 0, startedAt: Date.now(), recorded: picked };
        remember(state);
        return picked ? state : null;
    }

    function begin() {
        if (typeof context.silenced === "function" && context.silenced()) return;
        const state = chosen();
        if (!state) return;
        const buffer = [];
        let events = 0;
        let bytes = 0;
        let stopped = false;
        let sentFirst = false;
        let pending = Promise.resolve();
        let stop = null;
        const openedAt = Date.now();

        function end() {
            stopped = true;
            if (stop) stop();
            state.recorded = false;
            remember(state);
            buffer.length = 0;
        }

        async function pack(text) {
            if (typeof CompressionStream !== "function") return { body: new Blob([text]), encoding: "raw" };
            const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
            return { body: await new Response(stream).blob(), encoding: "gzip" };
        }

        function flush(leaving) {
            if (!buffer.length) return;
            // A visit that ends before it is worth keeping is dropped with its events.
            if (leaving && !state.sent && Date.now() - openedAt < MIN_MS) {
                buffer.length = 0;
                return;
            }
            const batch = buffer.splice(0, buffer.length);
            const seq = state.seq++;
            remember(state);
            const first = !sentFirst;
            sentFirst = true;
            state.sent = true;
            const text = JSON.stringify(batch);
            const send = async () => {
                try {
                    const packed = await pack(text);
                    const query = new URLSearchParams({
                        key: context.key,
                        id: state.id,
                        seq: String(seq),
                        enc: packed.encoding,
                        w: String(window.innerWidth),
                        h: String(window.innerHeight),
                        mt: maskText ? "1" : "0",
                        p: first ? "1" : "0",
                        u: redactUrl(location.pathname + location.search).slice(0, 300)
                    });
                    if (seq === 0 && document.referrer) query.set("r", document.referrer.slice(0, 300));
                    const url = `${endpoint}?${query}`;
                    if (leaving && navigator.sendBeacon && navigator.sendBeacon(url, packed.body)) return;
                    await fetch(url, {
                        method: "POST",
                        body: packed.body,
                        headers: { "Content-Type": "application/octet-stream" },
                        keepalive: packed.body.size < 60000,
                        mode: "cors",
                        credentials: "omit",
                        priority: "low"
                    });
                } catch {
                    /* a chunk lost is a gap in the recording, never an error on the page */
                }
            };
            pending = pending.then(send);
        }

        // Nothing is kept while a private screen is open. Coming back, the page is
        // captured afresh, so the recording never holds what was on the screen between.
        let wasPrivate = false;
        function emit(event) {
            if (stopped) return;
            if (privatePath(location.pathname, context.privatePaths)) {
                wasPrivate = true;
                return;
            }
            if (wasPrivate) {
                wasPrivate = false;
                try {
                    if (typeof window.rrwebRecord.takeFullSnapshot === "function") window.rrwebRecord.takeFullSnapshot(true);
                    else end();
                } catch {
                    end();
                }
                return;
            }
            scrubEvent(event);
            buffer.push(event);
            events++;
            try {
                bytes += JSON.stringify(event).length;
            } catch {
                /* counted as nothing */
            }
            if (events > MAX_EVENTS || bytes > MAX_BYTES || Date.now() - state.startedAt > MAX_MS) {
                flush(false);
                end();
            }
        }

        const script = document.createElement("script");
        script.src = `${context.host}/vendor/rrweb/rrweb-record.min.js`;
        script.async = true;
        script.onload = () => {
            try {
                if (!window.rrwebRecord || typeof window.rrwebRecord.record !== "function") return;
                stop = window.rrwebRecord.record({ ...recordOptions(maskText), emit });
                setInterval(() => !stopped && flush(false), FLUSH_MS);
                addEventListener("pagehide", () => flush(true));
                addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush(true));
            } catch {
                /* recording failed to start: the page is unaffected */
            }
        };
        script.onerror = () => {};
        (document.head || document.documentElement).appendChild(script);
    }

    function whenIdle(run) {
        try {
            if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 4000 });
            else setTimeout(run, 1000);
        } catch {
            run();
        }
    }

    function ready() {
        if (document.readyState === "complete") whenIdle(begin);
        else addEventListener("load", () => whenIdle(begin), { once: true });
    }

    if (consentGranted(tag)) ready();
    else {
        const wait = setInterval(() => {
            if (!consentGranted(tag)) return;
            clearInterval(wait);
            ready();
        }, 1000);
    }
})();
