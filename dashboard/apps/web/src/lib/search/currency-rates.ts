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
 * The rules live in `@polaris/core` `rateSource`, shared with the desktop app.
 */

import * as core from "@polaris/core";

const source = core.rateSource((url, init) => fetch(url, init), "search");

/** The rates to hand the calculator, or null when none could ever be read. */
export function currencyRates(now: number = Date.now()): Promise<core.CurrencyRates | null> {
    return source.rates(now);
}

/** Forgets what was read, for tests. */
export function resetCurrencyRates(): void {
    source.reset();
}
