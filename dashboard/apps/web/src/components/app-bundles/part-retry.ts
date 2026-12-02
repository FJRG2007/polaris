/**
 * Getting an app's part onto the page over a connection that drops requests.
 *
 * An app's browser half arrives as an ES module the browser imports, and one
 * part pulls in dozens of files at once (Hospitality's till: 74). On a phone a
 * request in that burst is sometimes cut - a switch from Wi-Fi to the mobile
 * network, the app sent to the background mid-load, a relay that drops a
 * stream - and the browser then remembers the failure: the module map of the
 * page keeps it for the life of the document, so importing the same address
 * again fails at once without asking the network (WebKit sends no request at
 * all; Chromium fails the same way). That is why "Part of this page did not
 * load" stayed on screen until a reload, and why a reload cured it (BUG-0206).
 *
 * So a failed import is tried again after a pause, under an address the page
 * has never asked for: the retry number goes into the path, not the query, so
 * every chunk the module imports by a relative path is a fresh address too, and
 * a chunk whose failure the browser remembers is fetched again. The server
 * serves the same files under that address (`/api/app-bundles/...`). The
 * retries stop at the first failure that is not the network's - a module that
 * does not parse fails the same way every time.
 *
 * Client-only, and kept small: it is loaded with the mount, before the runtime
 * (`runtime.ts`), whose own chunk can fail to arrive the same way.
 */

import { reportClientError } from "@/lib/client-error";
import { NETWORK_RETRY_DELAYS_MS } from "@/lib/network-retry";

/** The pause before each retry; after the last one the part says it failed. */
export const PART_RETRY_DELAYS_MS: readonly number[] = NETWORK_RETRY_DELAYS_MS;

/** What the browsers say when a module or a chunk did not arrive, as opposed to
 *  a module that arrived and failed to run. */
const LOAD_FAILURES: readonly RegExp[] = [
    /importing a module script failed/i,
    /failed to fetch dynamically imported module/i,
    /error loading dynamically imported module/i,
    /loading (?:css )?chunk .* failed/i,
    /failed to fetch/i,
    /^load failed$/i,
    /networkerror/i,
    /network ?error/i
];

/** Whether a failed import is worth trying again: the request, not the code. */
export function isLoadFailure(
    error: unknown,
    online: boolean = typeof navigator === "undefined" ? true : navigator.onLine !== false
): boolean {
    if (!online) return true;
    if (!error || typeof error !== "object") return false;
    const { name, message } = error as { name?: unknown; message?: unknown };
    if (name === "ChunkLoadError") return true;
    const text = typeof message === "string" ? message.trim() : "";
    return LOAD_FAILURES.some((pattern) => pattern.test(text));
}

/** The address an app bundle's file is served at, as a path or a whole URL:
 *  `/api/app-bundles/<app>/<version>/...`. */
const BUNDLE_ADDRESS = /^((?:https?:\/\/[^/]+)?\/api\/app-bundles\/[^/]+\/[^/~?#]+)(?:~r\d+)?(\/[^?#]+)$/;

/** Retries made on this page, so no two ever share an address. */
let retries = 0;

/**
 * An address for `src` this page has never imported: the retry number after the
 * version (`.../<version>~r3/client/x.js`), so the module's relative imports are
 * new addresses as well. Anything not shaped like a bundle file gets a query
 * parameter instead, which at least makes the module itself new.
 */
export function retryAddress(src: string): string {
    retries += 1;
    const match = BUNDLE_ADDRESS.exec(src);
    if (match) return `${match[1]}~r${retries}${match[2]}`;
    return `${src}${src.includes("?") ? "&" : "?"}retry=${retries}`;
}

function pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `load` until it works, pausing between tries, for as long as the failure
 * is the network's (`isLoadFailure`). `attempt` is 0 the first time. The last
 * failure is rethrown, so the caller can say the part did not load.
 */
export async function withRetry<T>(
    load: (attempt: number) => Promise<T>,
    {
        delays = PART_RETRY_DELAYS_MS,
        wait = pause,
        retryable = isLoadFailure
    }: {
        delays?: readonly number[];
        wait?: (ms: number) => Promise<void>;
        retryable?: (error: unknown) => boolean;
    } = {}
): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await load(attempt);
        } catch (error) {
            const delay = delays[attempt];
            if (delay === undefined || !retryable(error)) throw error;
            await wait(delay);
        }
    }
}

/** What the server answered for `url`, asked outside the module loader: the one
 *  thing a failed import does not say. Never throws. */
export async function probe(url: string): Promise<string> {
    try {
        const answer = await fetch(url, { cache: "no-store", credentials: "same-origin" });
        return `${answer.status} ${answer.headers.get("content-type") ?? "no content-type"}`;
    } catch (error) {
        return `no answer (${error instanceof Error ? error.name : "error"})`;
    }
}

/** Say why a part did not load, in the console and in the server's log, so the
 *  next report names the address and the error instead of "it did not load". */
export function reportPartFailure(src: string, error: unknown, answer: string): void {
    const name = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    console.error(`polaris: an app part did not load from ${src} (${name}: ${message}; server: ${answer})`);
    const report = new Error(`${src}: ${message} (server: ${answer})`);
    report.name = name;
    reportClientError(report, "part");
}

/** The runtime the parts are drawn with, its own chunk retried like a part. */
export function loadRuntime(): Promise<typeof import("./runtime")> {
    return withRetry(() => import("./runtime"));
}

/**
 * Call `retry` when a part that failed is worth trying again by itself: the
 * connection came back, or the page was looked at again (a phone back from the
 * pocket, a tab brought forward). Returns the function that stops listening.
 */
export function onPartRecovery(retry: () => void): () => void {
    const visible = () => {
        if (document.visibilityState === "visible") retry();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", visible);
    return () => {
        window.removeEventListener("online", retry);
        document.removeEventListener("visibilitychange", visible);
    };
}
