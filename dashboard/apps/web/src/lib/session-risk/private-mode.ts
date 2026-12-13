/**
 * Whether the page runs in a private (incognito) window, as far as the browser
 * lets a page tell. A soft signal and a display value only: it shortens the
 * session and hides "remember this device", and it never ends anything, because
 * every one of these tells can be wrong on some build.
 *
 * Two steps, both feature-detected and neither using eval:
 *
 * 1. Which engine runs the page, from the length of the message a known
 *    RangeError carries - `(-1).toFixed(-1)` says it differently in V8 (51
 *    characters), SpiderMonkey (25) and JavaScriptCore (43 or 44). The message
 *    is the engine's own; a user-agent string is whatever it was told to say.
 * 2. The engine's private-window tell:
 *    - Chromium caps a private window's storage quota far below a normal one's,
 *      so a quota under twice the JS heap limit (or 1 GiB where that is not
 *      exposed) reads as private. A small disk caps it too, so this answer is shown
 *      on the page and never reported (`reportablePrivateMode`).
 *    - Firefox and Safari refuse the origin-private file system in a private
 *      window: `navigator.storage.getDirectory()` rejects (Firefox with a
 *      security error, Safari with "unknown transient reason").
 *
 * Null when the browser gives no answer either way.
 */

export type Engine = "chromium" | "gecko" | "webkit" | "unknown";

/** The engine, from the length of its own `toFixed` RangeError message. */
export function engineFromMessageLength(length: number): Engine {
    if (length === 51) return "chromium";
    if (length === 25) return "gecko";
    if (length === 43 || length === 44) return "webkit";
    return "unknown";
}

export function detectEngine(): Engine {
    try {
        (-1).toFixed(-1);
    } catch (error) {
        return engineFromMessageLength(error instanceof Error ? error.message.length : 0);
    }
    return "unknown";
}

/** Chromium: a quota below this many bytes reads as a private window. */
export function chromiumQuotaLimit(heapLimit: number | undefined): number {
    return typeof heapLimit === "number" && heapLimit > 0 ? heapLimit * 2 : 2 * 1024 * 1024 * 1024;
}

interface StorageLike {
    estimate?: () => Promise<{ quota?: number }>;
    getDirectory?: () => Promise<unknown>;
}

/** The private-window answer for an engine, given the platform's storage API. */
export async function privateModeFor(
    engine: Engine,
    storage: StorageLike | undefined,
    heapLimit: number | undefined
): Promise<boolean | null> {
    if (!storage) return null;
    try {
        if (engine === "chromium") {
            if (typeof storage.estimate !== "function") return null;
            const { quota } = await storage.estimate();
            return typeof quota === "number" ? quota < chromiumQuotaLimit(heapLimit) : null;
        }
        if (engine === "gecko" || engine === "webkit") {
            if (typeof storage.getDirectory !== "function") return null;
            try {
                await storage.getDirectory();
                return false;
            } catch (error) {
                const message =
                    error instanceof Error
                        ? error.message.toLowerCase()
                        : String(error).toLowerCase();
                return message.includes("security") || message.includes("unknown transient reason");
            }
        }
    } catch {
        return null;
    }
    return null;
}

/** The answer for the page this runs in. */
export async function detectPrivateMode(): Promise<boolean | null> {
    if (typeof navigator === "undefined") return null;
    const heap = (performance as Performance & { memory?: { jsHeapSizeLimit?: number } }).memory
        ?.jsHeapSizeLimit;
    return privateModeFor(detectEngine(), navigator.storage as StorageLike | undefined, heap);
}

/**
 * The answer the server may act on. Chromium's quota tell is a guess that a
 * small disk gives too, so its "private" stays on this page and is never sent.
 */
export function reportablePrivateMode(engine: Engine, answer: boolean | null): boolean | null {
    return answer === true && engine === "chromium" ? null : answer;
}

/** The answer for this page, as the proof call reports it. */
export async function reportedPrivateMode(): Promise<boolean | null> {
    return reportablePrivateMode(detectEngine(), await detectPrivateMode());
}
