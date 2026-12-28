/**
 * Keeping the router from leaving the page while leaving it would cost something.
 *
 * Next's App Router turns every RSC request that does not come back as flight
 * data from this very build into a full page load (`fetchServerResponse`:
 * a request that fails, an answer that is not flight data or not 2xx, and an
 * answer whose build id differs all end in `doMpaNavigation`). That load is a
 * reload nobody asked `safeToReload` about. While an update rolls over it is
 * what every `router.refresh()` becomes: the new container answers with its own
 * build, or the old one drops the request on its way out, and the router
 * replaces the page - which hangs up a call in progress, in every tab that
 * refreshed at that moment (BUG-0426).
 *
 * A refresh of the screen somebody is looking at never loads the page, held or
 * not (`quietly`); a tab out of sight with nothing unsaved takes the full load.
 *
 * So while something holds the page (`safeToReload` refuses: a call, a
 * recording, unsaved work), a request for the screen the tab is already on - a
 * refresh, or a replace that only trims the query - that would have become a
 * full load is answered here instead with an empty flight answer from this
 * build: the router keeps the screen it has, and the call goes on. The new
 * build is reported to `new-build`, whose banner takes it once nothing is held.
 * A request for another screen is somebody going somewhere, and on a replaced
 * build getting there is a full load - which `call-resume` carries the call
 * through. What it cannot carry it through is a load while nothing answers: the
 * page becomes the edge's 404 or the vacant page, and the call goes with it
 * (BUG-0027). So during a call such a request is held, and asked again, until
 * Polaris answers, and then sent once more: what answered was the probe, not yet
 * the screen.
 */

import { isIdle } from "@/lib/idle";
import { isCallLive } from "@/lib/keep-call";
import { safeToReload } from "@/lib/reload-safety";
import { checkForNewBuild, fetchCurrentBuild } from "@/lib/new-build";

/** Next's content type for flight data. */
const FLIGHT_TYPE = "text/x-component";

/** The longest wait between two asks of a navigation held during a call. */
const HELD_MAX_MS = 8_000;

/** How much of an answer is read looking for its build id before giving up. */
const PEEK_LIMIT = 256 * 1024;

/** The build id the root row (`0:`) of a flight payload carries, or null. */
export function flightBuildId(text: string): string | null {
    const root = /(?:^|\n)0:\{[^\n]*?"b":"([^"\\]*)"/.exec(text);
    return root ? root[1]! : null;
}

let ownBuild: string | null = null;

/** The build id this document was rendered with, read from the flight data
 *  Next inlined into it. Null when it cannot be found. */
export function documentBuildId(): string | null {
    if (ownBuild !== null) return ownBuild;
    const pushed = (globalThis as { __next_f?: unknown }).__next_f;
    const text = Array.isArray(pushed)
        ? pushed
              .map((entry) =>
                  Array.isArray(entry) && entry[0] === 1 && typeof entry[1] === "string"
                      ? entry[1]
                      : ""
              )
              .join("")
        : "";
    ownBuild = flightBuildId(text) ?? scriptedBuildId();
    return ownBuild;
}

/** The same, from the inline scripts that carried it: a chunk that arrived after
 *  the router started is handed to it and never kept in `__next_f`. There it is
 *  still a string literal, so its quotes are escaped. */
function scriptedBuildId(): string | null {
    if (typeof document === "undefined") return null;
    for (const script of Array.from(document.scripts)) {
        if (!script.text.includes("__next_f")) continue;
        const found = /0:\{\\"(?:P\\":[^,]*,\\")?b\\":\\"([^"\\]*)\\"/.exec(script.text);
        if (found) return found[1]!;
    }
    return null;
}

/** For tests: forget the build id read from the document. */
export function resetDocumentBuildId(): void {
    ownBuild = null;
}

/** What the router is asking for: the screen this tab is on, another one, or
 *  nothing this guard looks at. */
function flightRequest(
    input: RequestInfo | URL,
    init: RequestInit | undefined
): "here" | "away" | null {
    const request = input instanceof Request ? input : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (method !== "GET") return null;
    const headers = new Headers(init?.headers ?? request?.headers);
    if (headers.get("rsc") !== "1" || headers.has("next-action")) return null;
    try {
        const url = new URL(request ? request.url : String(input), location.href);
        if (url.origin !== location.origin) return null;
        return url.pathname === location.pathname ? "here" : "away";
    } catch {
        return null;
    }
}

/** Resolves after `ms`, or as soon as the request is given up on. */
function pause(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const done = (): void => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal?.addEventListener("abort", done);
    });
}

/**
 * A request for another screen made during a call. Whatever is not flight data
 * becomes a full load, so that is only let through once Polaris answers. Until
 * then the router keeps the screen it has, and the call with it. A request the
 * router gives up on rejects with its abort reason, as a fetch would.
 */
async function heldWhileAway(
    send: () => Promise<Response>,
    signal: AbortSignal | null | undefined
): Promise<Response> {
    let again = false;
    for (let tries = 0; ; tries++) {
        signal?.throwIfAborted();
        let response: Response | null = null;
        let failure: unknown;
        try {
            response = await send();
        } catch (error) {
            failure = error;
        }
        const flight =
            response?.ok &&
            (response.headers.get("content-type") ?? "").startsWith(FLIGHT_TYPE);
        let settled = flight || !isCallLive();
        let answered = false;
        if (!settled && !signal?.aborted) {
            answered = (await fetchCurrentBuild(signal)) !== undefined;
            settled = answered && again;
        }
        if (signal?.aborted) {
            void response?.body?.cancel().catch(() => undefined);
            signal.throwIfAborted();
        }
        if (settled) {
            if (response) return response;
            throw failure;
        }
        void response?.body?.cancel().catch(() => undefined);
        // Polaris answers, so this is asked once more at once: the failure may
        // be the old server's, from just before the new one took over.
        again = answered;
        if (!answered) await pause(Math.min(1_000 * 2 ** tries, HELD_MAX_MS), signal);
    }
}

/** The build id an answer carries, read from a copy of it. Null when it cannot
 *  be told. The answer itself is left unread for the router. */
async function answerBuildId(response: Response): Promise<string | null> {
    const body = response.clone().body;
    if (!body) return null;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    try {
        while (text.length < PEEK_LIMIT) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
            const found = flightBuildId(text);
            if (found !== null) return found;
        }
        return flightBuildId(text);
    } catch {
        return null;
    } finally {
        void reader.cancel().catch(() => undefined);
    }
}

/** An answer that tells the router nothing changed: no new segments, this build. */
function keptAnswer(build: string, url: string): Response {
    const answer = new Response(`0:${JSON.stringify({ b: build, f: [], S: false })}\n`, {
        status: 200,
        headers: { "content-type": FLIGHT_TYPE }
    });
    // The router reads the address back off the answer.
    Object.defineProperty(answer, "url", { value: url });
    return answer;
}

let skewed = false;

/** Whether this tab has drawn a newer build's data with its own code. A render
 *  that fails after that is the update's doing (`use-stale-recovery`). */
export function runningSkewed(): boolean {
    return skewed;
}

/** `response` with its build id rewritten to this tab's, as it streams in. */
function asOwnBuild(response: Response, theirs: string, own: string, url: string): Response {
    const needle = `"b":"${theirs}"`;
    const encoder = new TextEncoder();
    // One character per byte, so an index in the text is an index in the bytes.
    const latin = new TextDecoder("latin1");
    let pending = new Uint8Array(0);
    let done = false;
    const body = response.body!.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                if (done) return controller.enqueue(chunk);
                const joined = new Uint8Array(pending.length + chunk.length);
                joined.set(pending);
                joined.set(chunk, pending.length);
                const at = latin.decode(joined).indexOf(needle);
                if (at === -1) {
                    pending = joined;
                    return;
                }
                done = true;
                controller.enqueue(joined.slice(0, at));
                controller.enqueue(encoder.encode(`"b":"${own}"`));
                controller.enqueue(joined.slice(at + needle.length));
            },
            flush(controller) {
                if (!done) controller.enqueue(pending);
            }
        })
    );
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const answer = new Response(body, { status: response.status, headers });
    Object.defineProperty(answer, "url", { value: response.url || url });
    Object.defineProperty(answer, "redirected", { value: response.redirected });
    return answer;
}

/**
 * A refresh of the screen somebody is looking at, with nothing holding the page.
 * The update is not taken here: a full load is a reload nobody asked for. A
 * request that got no dashboard keeps the screen, and a newer build's answer is
 * drawn by the code already loaded, as Next itself does with a server action's.
 */
async function quietly(
    sent: Promise<Response>,
    url: string,
    signal: AbortSignal | null | undefined
): Promise<Response> {
    const build = documentBuildId();
    if (build === null) return sent;
    let response: Response;
    try {
        response = await sent;
    } catch (error) {
        if (signal?.aborted) throw error;
        void checkForNewBuild();
        return keptAnswer(build, url);
    }
    if (response.status >= 502 && response.status <= 504) {
        void checkForNewBuild();
        return keptAnswer(build, url);
    }
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !type.startsWith(FLIGHT_TYPE)) return response;
    const theirs = await answerBuildId(response);
    if (theirs === null || theirs === build) return response;
    skewed = true;
    void checkForNewBuild();
    return asOwnBuild(response, theirs, build, url);
}

/** What the router gets for an in-place request. */
async function settle(
    sent: Promise<Response>,
    url: string,
    signal: AbortSignal | null | undefined
): Promise<Response> {
    // Out of sight with nothing to lose, the router's full load is how the
    // update is picked up.
    if (safeToReload()) return isIdle() ? sent : quietly(sent, url, signal);
    let response: Response;
    try {
        response = await sent;
    } catch (error) {
        // The page going away aborts the router's requests itself.
        const build = documentBuildId();
        if (signal?.aborted || safeToReload() || build === null) throw error;
        // The old container dropping it on its way out, or nothing answering.
        void checkForNewBuild();
        return keptAnswer(build, url);
    }
    if (safeToReload()) return response;
    const build = documentBuildId();
    if (build === null) return response;
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !type.startsWith(FLIGHT_TYPE)) {
        void checkForNewBuild();
        return keptAnswer(build, url);
    }
    const theirs = await answerBuildId(response);
    if (theirs === null || theirs === build) return response;
    void response.body?.cancel().catch(() => undefined);
    // Proof enough that the deployment moved: the banner says so now and takes
    // the update once nothing holds the page.
    void checkForNewBuild({ failed: true });
    return keptAnswer(build, url);
}

let installed = false;

/** Start guarding. Idempotent; the shell calls it once per page. */
export function guardHardNavigations(): void {
    if (installed || typeof window === "undefined") return;
    installed = true;
    const original = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
        const asked = flightRequest(input, init);
        const send = () => original.call(this, input, init);
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        if (asked === "away" && isCallLive()) return heldWhileAway(send, signal);
        if (asked !== "here") return send();
        const url = new URL(
            input instanceof Request ? input.url : String(input),
            location.href
        ).toString();
        return settle(send(), url, signal);
    };
}
