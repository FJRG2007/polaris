/**
 * The limiter's environment switch, which the side-by-side suite cannot reach:
 * the library reads `NODE_ENV` once when it loads, and the suite runs as
 * `test`. Here the module is loaded again under `production`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
});

async function loadAs(nodeEnv: string) {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("TEST", "");
    return import("../../src/core/rate-limit.js");
}

describe("the rate limiter in production", () => {
    it("is on by default, and shares one bucket per path when no address can be believed", async () => {
        const limiter = await loadAs("production");
        expect(limiter.RATE_LIMIT_ON_BY_DEFAULT).toBe(true);
        expect(limiter.clientAddress(new Headers())).toBeNull();
        expect(limiter.clientAddress(new Headers({ "x-forwarded-for": "a, b" }))).toBeNull();
        expect(limiter.clientAddress(new Headers({ "x-forwarded-for": "203.0.113.5" }))).toBe(
            "203.0.113.5"
        );

        const instance = limiter.createRateLimiter({ basePath: "/api/auth", now: () => 1_000 });
        const request = (address?: string) =>
            new Request("http://polaris.test/api/auth/sign-in/email", {
                headers: address ? { "x-forwarded-for": address } : {}
            });
        // Two callers with no address share the bucket: the fourth is refused.
        expect(instance.check(request())).toBeNull();
        expect(instance.check(request())).toBeNull();
        expect(instance.check(request())).toBeNull();
        const refused = instance.check(request());
        expect(refused?.status).toBe(429);
        expect(refused?.headers.get("X-Retry-After")).toBe("10");
        // A caller with its own address is counted apart.
        expect(instance.check(request("203.0.113.5"))).toBeNull();
    });

    it("is off in development, where a missing address counts as loopback", async () => {
        const limiter = await loadAs("development");
        expect(limiter.RATE_LIMIT_ON_BY_DEFAULT).toBe(false);
        expect(limiter.clientAddress(new Headers())).toBe("127.0.0.1");
        const instance = limiter.createRateLimiter({ basePath: "/api/auth" });
        for (let i = 0; i < 10; i += 1) {
            expect(
                instance.check(new Request("http://polaris.test/api/auth/sign-in/email"))
            ).toBeNull();
        }
    });
});

describe("the rate limiter's bounded memory", () => {
    it("drops the least recently used default-rule buckets first, keeping a sign-in limit", async () => {
        const limiter = await loadAs("production");
        let clock = 1_000;
        const instance = limiter.createRateLimiter({
            basePath: "/api/auth",
            maxEntries: 50,
            now: () => clock
        });
        const request = (path: string) =>
            new Request(`http://polaris.test/api/auth${path}`, {
                headers: { "x-forwarded-for": "203.0.113.9" }
            });
        for (let i = 0; i < 3; i += 1) expect(instance.check(request("/sign-in/email"))).toBeNull();
        expect(instance.check(request("/probe/kept"))).toBeNull();
        for (let i = 0; i < 500; i += 1) {
            clock += 1;
            expect(instance.check(request(`/flood-${i}`))).toBeNull();
        }
        expect(instance.check(request("/sign-in/email"))?.status).toBe(429);
        for (let i = 0; i < 100; i += 1) expect(instance.check(request("/probe/kept"))).toBeNull();
        expect(instance.check(request("/probe/kept"))?.status).toBe(429);
    });

    it("keeps a recently used bucket over an older one when it has to evict", async () => {
        const limiter = await loadAs("production");
        let clock = 1_000;
        const instance = limiter.createRateLimiter({
            basePath: "/api/auth",
            maxEntries: 10,
            now: () => clock
        });
        const request = (path: string) =>
            new Request(`http://polaris.test/api/auth${path}`, {
                headers: { "x-forwarded-for": "203.0.113.9" }
            });
        for (let i = 0; i < 100; i += 1) instance.check(request("/probe/old"));
        for (let i = 0; i < 20; i += 1) {
            clock += 1;
            expect(instance.check(request("/probe/old"))?.status).toBe(429);
            expect(instance.check(request(`/flood-${i}`))).toBeNull();
        }
        expect(instance.check(request("/probe/old"))?.status).toBe(429);
    });
});
