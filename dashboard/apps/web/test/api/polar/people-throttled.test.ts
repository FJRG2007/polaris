/**
 * `/api/polar/people` answers a throttled or blocked lookup with 429 and a
 * Retry-After header, never a 500.
 */

import { describe, expect, it, vi } from "vitest";

const findPeople = vi.fn();

vi.mock("@/lib/polar/access", () => ({
    polarCaller: async () => ({ id: "user-fixture" }),
    polarUsersAmong: vi.fn()
}));
vi.mock("@/lib/people-search", () => ({ findPeople }));
const rateLimit = vi.fn(async () => ({ ok: true, retryAfterMs: 0 }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string, values?: { minutes?: number }) =>
        `${key}:${values?.minutes ?? ""}`
}));

const { LookupThrottled } = await import("@/lib/people/lookup-guard");
const { GET } = await import("@/app/api/polar/people/route");

describe("GET /api/polar/people", () => {
    it("answers 429 with Retry-After when the lookup guard refuses", async () => {
        findPeople.mockRejectedValueOnce(new LookupThrottled(5 * 60_000));
        const response = await GET(new Request("https://polaris.test/api/polar/people?q=fixture"));
        expect(response.status).toBe(429);
        expect(response.headers.get("Retry-After")).toBe("300");
        expect(await response.json()).toEqual(
            expect.objectContaining({ error: "directory.throttled:5", results: [] })
        );
    });

    it("answers the same sentence when the route's own limit refuses", async () => {
        rateLimit.mockResolvedValueOnce({ ok: false, retryAfterMs: 90_000 });
        const response = await GET(new Request("https://polaris.test/api/polar/people?q=fixture"));
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual(
            expect.objectContaining({ error: "directory.throttled:2" })
        );
    });

    it("answers the people found otherwise", async () => {
        findPeople.mockResolvedValueOnce({ people: [{ id: "u1", name: "Fixture" }], withheld: 0 });
        const response = await GET(new Request("https://polaris.test/api/polar/people?q=fixture"));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            results: [{ id: "u1", name: "Fixture" }],
            withheld: 0
        });
    });
});
