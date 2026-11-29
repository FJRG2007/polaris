/**
 * Exchange rates for Polaris search's calculator ("100 usd in gbp", "0.5 btc to
 * eur"). The calculator never fetches: a server reads the feed, checks it with
 * `parseRateFeed`, keeps it, and hands the result to `calculation` as data.
 *
 * The feed is Frankfurter (frankfurter.dev): free, no key, reference rates for
 * fiat currencies and the main crypto assets, published once or a few times a
 * day. `GET /v2/rates?base=EUR` answers an array of
 * `{ date, base, quote, rate }`.
 */

import { z } from "zod";

/** Rates against one base: 1 `base` buys `rates[code]` of `code`. */
export interface CurrencyRates {
    readonly base: string;
    /** The newest date any rate is from, "2026-11-27". */
    readonly date: string;
    readonly rates: Readonly<Record<string, number>>;
}

export const RATE_FEED_URL = "https://api.frankfurter.dev/v2/rates?base=EUR";

/** More rows than the feed has ever published means it is not the feed. */
const MAX_RATES = 1000;

const rateFeedSchema = z
    .array(
        z.object({
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            base: z.literal("EUR"),
            quote: z.string().regex(/^[A-Z0-9]{2,10}$/),
            rate: z.number().positive().finite()
        })
    )
    .min(1)
    .max(MAX_RATES);

/** The feed's answer as rates, or null when it is not the shape it should be. */
export function parseRateFeed(body: unknown): CurrencyRates | null {
    const parsed = rateFeedSchema.safeParse(body);
    if (!parsed.success) return null;
    const rates: Record<string, number> = { EUR: 1 };
    let date = "";
    for (const row of parsed.data) {
        rates[row.quote] = row.rate;
        if (row.date > date) date = row.date;
    }
    return { base: "EUR", date, rates };
}

const ratesSchema = z.object({
    base: z.string().regex(/^[A-Z0-9]{2,10}$/),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    rates: z.record(z.string().regex(/^[A-Z0-9]{2,10}$/), z.number().positive().finite())
});

/** Rates handed back by Polaris's own endpoint (or a cache), checked again, as
 *  they crossed a network or sat in storage. */
export function parseCurrencyRates(body: unknown): CurrencyRates | null {
    const parsed = ratesSchema.safeParse(body);
    if (!parsed.success || Object.keys(parsed.data.rates).length > MAX_RATES) return null;
    return parsed.data;
}

/** `value` in `from`, in `to`; null when either has no rate. */
export function convertCurrency(value: number, from: string, to: string, rates: CurrencyRates | null | undefined): number | null {
    if (from === to) return value;
    if (!rates) return null;
    const fromRate = from === rates.base ? 1 : rates.rates[from];
    const toRate = to === rates.base ? 1 : rates.rates[to];
    if (!fromRate || !toRate) return null;
    return (value / fromRate) * toRate;
}

/** The feed is read once or a few times a day; rates this old are refreshed. */
export const RATES_FRESH_MS = 6 * 60 * 60 * 1000;
/** How long a failed read waits before the feed is asked again. */
const RETRY_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;
/** The feed is a few tens of kilobytes; anything far bigger is not it. */
const MAX_BYTES = 1024 * 1024;

/** The slice of `fetch` the feed is read with: the platform's, or Electron's `net.fetch`. */
export type FeedFetch = (
    url: string,
    init: { headers: Record<string, string>; cache: "no-store"; signal: AbortSignal }
) => Promise<{ readonly ok: boolean; readonly status: number; text(): Promise<string> }>;

/** Exchange rates kept in memory by whoever reads the feed (the dashboard's
 *  server, the desktop app), so every question shares one request every few hours. */
export interface RateSource {
    /** The rates to hand the calculator, or null when none could ever be read.
     *  Stale while it revalidates: rates once read are answered at once, and a
     *  refresh runs behind them when they are old; a failed read keeps the last
     *  good ones and is not tried again for a while. */
    rates(now?: number): Promise<CurrencyRates | null>;
    /** What is in memory now, without asking the feed. */
    current(): CurrencyRates | null;
    /** Forgets what was read, for tests. */
    reset(): void;
}

export function rateSource(fetcher: FeedFetch, label = "calculator"): RateSource {
    let cached: { rates: CurrencyRates; at: number } | null = null;
    let inflight: Promise<CurrencyRates | null> | null = null;
    let failedAt = Number.NEGATIVE_INFINITY;

    async function read(): Promise<CurrencyRates | null> {
        try {
            const response = await fetcher(RATE_FEED_URL, {
                headers: { accept: "application/json" },
                cache: "no-store",
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            if (!response.ok) throw new Error(`rate feed answered ${response.status}`);
            const text = await response.text();
            if (text.length > MAX_BYTES) throw new Error("rate feed answer is too large");
            const rates = parseRateFeed(JSON.parse(text));
            if (!rates) throw new Error("rate feed answer is not in the expected shape");
            cached = { rates, at: Date.now() };
            return rates;
        } catch (error) {
            failedAt = Date.now();
            console.warn(`[${label}] exchange rates could not be read:`, error instanceof Error ? error.message : error);
            return cached?.rates ?? null;
        }
    }

    return {
        async rates(now = Date.now()) {
            if (cached && now - cached.at < RATES_FRESH_MS) return cached.rates;
            if (!inflight && now - failedAt >= RETRY_MS) {
                inflight = read().finally(() => {
                    inflight = null;
                });
            }
            if (cached) return cached.rates;
            return inflight ?? null;
        },
        current: () => cached?.rates ?? null,
        reset() {
            cached = null;
            inflight = null;
            failedAt = Number.NEGATIVE_INFINITY;
        }
    };
}
