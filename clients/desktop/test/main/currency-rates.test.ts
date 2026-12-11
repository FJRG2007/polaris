/**
 * The launcher's exchange rates: read only once money is typed, from the feed
 * the dashboard reads, and kept, so the next question is answered from memory.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const FEED = [
    { date: "2026-11-27", base: "EUR", quote: "USD", rate: 1.1 },
    { date: "2026-11-28", base: "EUR", quote: "GBP", rate: 0.85 }
];

const fetcher = vi.fn(async (_url: string) => Response.json(FEED));
vi.mock("electron", () => ({ net: { fetch: (url: string) => fetcher(url) } }));

const { answerWithRates } = await import("../../src/main/currency-rates");

afterEach(() => vi.restoreAllMocks());

describe("the launcher's exchange rates", () => {
    it("never reads the feed for a question without money", async () => {
        expect((await answerWithRates("2 + 2"))?.value).toBe("4");
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("reads the feed once money is typed, and answers from memory after", async () => {
        expect(await answerWithRates("100 usd in gbp")).toMatchObject({ value: "£77.27", copy: "77.27" });
        expect((await answerWithRates("10 usd in eur"))?.copy).toBe("9.09");
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.frankfurter.dev/v2/rates?base=EUR");
    });
});
