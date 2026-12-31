/**
 * Waiting out a model that is busy for a moment, and one that is slow.
 *
 * Polaris's router has already walked every key and retried within the time a
 * chat can hold open (`router/chain.ts`). A task nobody is watching can wait
 * longer than a chat, and ending it over a minute of rate limiting throws away
 * everything it had done: so the agent asks again, a bounded number of times,
 * as Claude Code does. A limit that names its reset hours away, a refused key
 * and an empty account are never retried here: waiting does not fix them.
 */

import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";

/** Waits between tries, in milliseconds. */
export const PATIENCE_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
/** Longest wait a provider may ask for and still be waited out. */
export const PATIENCE_MOST_MS = 120_000;

const PASSING: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504, 529]);

interface CallFailure {
    statusCode?: unknown;
    isRetryable?: unknown;
    message?: unknown;
    responseHeaders?: Record<string, string>;
}

/**
 * How long to wait before asking again after `error`, or null when asking
 * again would not help. `tried` is how many waits came before this one. Pure.
 */
export function patienceFor(error: unknown, tried: number): number | null {
    const wait = PATIENCE_MS[tried];
    if (wait === undefined || !error || typeof error !== "object") return null;
    const failure = error as CallFailure;
    const status = typeof failure.statusCode === "number" ? failure.statusCode : null;
    // No status is a connection that never answered, which the SDK marks.
    if (status === null ? failure.isRetryable !== true : !PASSING.has(status)) return null;
    // A named reset (`compat/errors.ts`): the limit is held, not passing.
    if (/resets at \d{4}-/.test(String(failure.message ?? ""))) return null;
    const asked = Number(failure.responseHeaders?.["retry-after"]) * 1_000;
    if (!Number.isFinite(asked)) return wait;
    return asked > PATIENCE_MOST_MS ? null : Math.max(wait, asked);
}

/** Resolves after `ms`; rejects at once when `signal` aborts. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const stop = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);
        signal.addEventListener("abort", stop, { once: true });
    });
}

/**
 * `fetch` for a model call, without the runtime's own time limits: Node's
 * gives up on an answer that sends no headers for five minutes, and a model
 * thinking hard at the highest effort takes longer than that. The call still
 * ends when its signal aborts or its connection breaks.
 */
export const modelFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
    const url = new URL(request.url);
    const headers: Record<string, string> = Object.fromEntries(request.headers);
    if (body) headers["content-length"] = String(body.length);
    return new Promise<Response>((resolve, reject) => {
        const failed = (cause: Error) =>
            // The shape the SDK reads as a connection failure worth retrying.
            reject(
                request.signal.aborted
                    ? request.signal.reason
                    : new TypeError("fetch failed", { cause })
            );
        const sent = (url.protocol === "https:" ? https : http).request(
            url,
            { method: request.method, headers, signal: request.signal },
            (answer) => {
                const received = new Headers();
                for (const [name, value] of Object.entries(answer.headers)) {
                    if (value !== undefined)
                        received.set(name, Array.isArray(value) ? value.join(", ") : value);
                }
                const status = answer.statusCode ?? 502;
                const empty = status === 204 || status === 304;
                resolve(
                    new Response(
                        empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>),
                        {
                            status,
                            statusText: answer.statusMessage,
                            headers: received
                        }
                    )
                );
            }
        );
        // A connection that died without saying so is noticed.
        sent.on("socket", (socket) => socket.setKeepAlive(true, 30_000));
        sent.on("error", failed);
        sent.end(body ?? undefined);
    });
};
