/**
 * How long a screen waits for a device before saying it did not answer. A status
 * read is several requests, each with its own timeout, so a hung device could
 * otherwise hold its card far longer than one of them.
 */

export const SCREEN_DEADLINE_MS = 12_000;

/** `work`, or `fallback` once `ms` pass. The work goes on; its result is dropped. */
export function within<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        void work.then(resolve, reject).finally(() => clearTimeout(timer));
    });
}
