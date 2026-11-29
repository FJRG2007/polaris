/**
 * The exchange rates the search calculator converts with, read on the server:
 * one request every few hours for everybody, the last good rates kept when the
 * feed is down or answers nonsense, and nothing made up when there never were any.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currencyRates, resetCurrencyRates } from "@/lib/search/currency-rates";

const FEED = [
    { date: "2026-11-27", base: "EUR", quote: "USD", rate: 1.1 },
    { date: "2026-11-28", base: "EUR", quote: "GBP", rate: 0.85 }
];
const HOUR = 60 * 60 * 1000;

function feedAnswers(...answers: (() => Response)[]): ReturnType<typeof vi.fn> {
    const fetcher = vi.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0]!)());
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
}

beforeEach(() => {
    resetCurrencyRates();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the calculator's exchange rates", () => {
    it("reads the feed once and answers from memory while it is fresh", async () => {
        const fetcher = feedAnswers(() => Response.json(FEED));
        const rates = await currencyRates();
        expect(rates).toEqual({ base: "EUR", date: "2026-11-28", rates: { EUR: 1, USD: 1.1, GBP: 0.85 } });
        expect(await currencyRates()).toBe(rates);
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("answers old rates at once and refreshes them behind", async () => {
        const fetcher = feedAnswers(
            () => Response.json(FEED),
            () => Response.json([{ date: "2026-11-29", base: "EUR", quote: "USD", rate: 1.2 }])
        );
        const first = await currencyRates();
        const later = Date.now() + 7 * HOUR;
        expect(await currencyRates(later)).toBe(first);
        await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
        await vi.waitFor(async () => expect((await currencyRates())?.rates.USD).toBe(1.2));
    });

    it("keeps the last good rates when the feed fails or answers nonsense", async () => {
        feedAnswers(
            () => Response.json(FEED),
            () => new Response("down", { status: 503 })
        );
        const first = await currencyRates();
        expect(await currencyRates(Date.now() + 7 * HOUR)).toBe(first);
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
        expect(await currencyRates()).toBe(first);
    });

    it("has no rates, rather than wrong ones, when none were ever read, and waits before asking again", async () => {
        const fetcher = feedAnswers(() => Response.json({ rates: { USD: "1.1" } }));
        expect(await currencyRates()).toBeNull();
        expect(await currencyRates()).toBeNull();
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("has none when the feed cannot be reached", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
        expect(await currencyRates()).toBeNull();
    });
});
