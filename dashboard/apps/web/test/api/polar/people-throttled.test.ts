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
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));

const { LookupThrottled } = await import("@/lib/people/lookup-guard");
const { GET } = await import("@/app/api/polar/people/route");

describe("GET /api/polar/people", () => {
    it("answers 429 with Retry-After when the lookup guard refuses", async () => {
        findPeople.mockRejectedValueOnce(new LookupThrottled(5 * 60_000));
        const response = await GET(new Request("https://polaris.test/api/polar/people?q=fixture"));
        expect(response.status).toBe(429);
        expect(response.headers.get("Retry-After")).toBe("300");
    });

    it("answers the people found otherwise", async () => {
        findPeople.mockResolvedValueOnce({ people: [{ id: "u1", name: "Fixture" }], withheld: 0 });
        const response = await GET(new Request("https://polaris.test/api/polar/people?q=fixture"));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ results: [{ id: "u1", name: "Fixture" }], withheld: 0 });
    });
});
