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
 * So while something holds the page (`safeToReload` refuses: a call, a
 * recording, unsaved work), a request for the screen the tab is already on - a
 * refresh, or a replace that only trims the query - that would have become a
 * full load is answered here instead with an empty flight answer from this
 * build: the router keeps the screen it has, and the call goes on. The new
 * build is reported to `new-build`, whose banner takes it once nothing is held.
 * A request for another screen is left alone: that is somebody going somewhere,
 * and on a replaced build getting there is a full load.
 */

import { checkForNewBuild } from "@/lib/new-build";
import { safeToReload } from "@/lib/reload-safety";

/** Next's content type for flight data. */
const FLIGHT_TYPE = "text/x-component";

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

/** Whether a request is the router asking for the screen this tab is on. */
function inPlaceFlightRequest(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
    const request = input instanceof Request ? input : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (method !== "GET") return false;
    const headers = new Headers(init?.headers ?? request?.headers);
    if (headers.get("rsc") !== "1" || headers.has("next-action")) return false;
    try {
        const url = new URL(request ? request.url : String(input), location.href);
        return url.origin === location.origin && url.pathname === location.pathname;
    } catch {
        return false;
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

/** What the router gets for an in-place request made while the page is held. */
async function settle(
    sent: Promise<Response>,
    url: string,
    signal: AbortSignal | null | undefined
): Promise<Response> {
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
        if (!inPlaceFlightRequest(input, init)) return original.call(this, input, init);
        const url = new URL(
            input instanceof Request ? input.url : String(input),
            location.href
        ).toString();
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        return settle(original.call(this, input, init), url, signal);
    };
}
