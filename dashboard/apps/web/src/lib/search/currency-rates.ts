/**
 * Exchange rates for the search calculator ("100 usd in gbp"), read on the
 * server from the public feed `@polaris/core` names (Frankfurter: free, no key)
 * and kept in memory, so every reader of this Polaris shares one request every
 * few hours instead of one each.
 *
 * Stale while it revalidates: once there are rates they are answered at once,
 * and a refresh runs behind them when they are old. A feed that is down or
 * answers nonsense leaves the last good rates in place and is not asked again
 * for a while; with none ever read, the calculator says the rate is missing.
 */

import * as core from "@polaris/core";

/** The feed publishes once or a few times a day. */
const FRESH_MS = 6 * 60 * 60 * 1000;
/** How long a failed read waits before the feed is asked again. */
const RETRY_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;
/** The feed is a few tens of kilobytes; anything far bigger is not it. */
const MAX_BYTES = 1024 * 1024;

let cached: { rates: core.CurrencyRates; at: number } | null = null;
let inflight: Promise<core.CurrencyRates | null> | null = null;
let failedAt = Number.NEGATIVE_INFINITY;

async function read(): Promise<core.CurrencyRates | null> {
    try {
        const response = await fetch(core.RATE_FEED_URL, {
            headers: { accept: "application/json" },
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        if (!response.ok) throw new Error(`rate feed answered ${response.status}`);
        const text = await response.text();
        if (text.length > MAX_BYTES) throw new Error("rate feed answer is too large");
        const rates = core.parseRateFeed(JSON.parse(text));
        if (!rates) throw new Error("rate feed answer is not in the expected shape");
        cached = { rates, at: Date.now() };
        return rates;
    } catch (error) {
        failedAt = Date.now();
        console.warn("[search] exchange rates could not be read:", error instanceof Error ? error.message : error);
        return cached?.rates ?? null;
    }
}

/** The rates to hand the calculator, or null when none could ever be read. */
export async function currencyRates(now: number = Date.now()): Promise<core.CurrencyRates | null> {
    if (cached && now - cached.at < FRESH_MS) return cached.rates;
    if (!inflight && now - failedAt >= RETRY_MS) {
        inflight = read().finally(() => {
            inflight = null;
        });
    }
    if (cached) return cached.rates;
    return inflight ?? null;
}

/** Forgets what was read, for tests. */
export function resetCurrencyRates(): void {
    cached = null;
    inflight = null;
    failedAt = Number.NEGATIVE_INFINITY;
}
