/**
 * When the sign-in QR asks the server for something. Pure, so the timing the
 * panel lives by can be asserted without a clock or a network.
 *
 * The code is renewed shortly before it runs out rather than after: a phone
 * pointed at a code in its last second would scan one the server has already
 * thrown away. A failed request is retried with a growing pause, so a screen
 * left open through a dropped connection comes back by itself without
 * hammering a server that is not answering.
 */

/** How long before the end of its life a code is replaced. */
export const RENEW_AHEAD_MS = 15_000;

/** The shortest a code is kept on screen before it is replaced. */
const MIN_SHOWN_MS = 5_000;

/** The first pause after a failure, and the longest one. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;

/** How long to keep a code on screen before opening the next one. */
export function renewDelayMs(lifetimeMs: number): number {
    if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) return MIN_SHOWN_MS;
    return Math.max(MIN_SHOWN_MS, lifetimeMs - RENEW_AHEAD_MS);
}

/** The pause before the next attempt after `failures` failures in a row. */
export function retryDelayMs(failures: number): number {
    const step = Math.max(0, Math.floor(failures) - 1);
    return Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(step, 10));
}
