/**
 * The rules answer for everything on the public address (BUG-0320): an API
 * request the policy router sends in is decided like a page, and one the rules
 * refuse gets nothing.
 */

import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "a-secret-that-is-long-enough-for-this";

function apiRequest(path: string, stamp = "policy"): NextRequest {
    return new NextRequest(`https://203.0.113.10${path}`, {
        headers: { "x-polaris-public-ip": stamp, "x-forwarded-for": "203.0.113.50", "user-agent": "curl/8.4.0" }
    });
}

describe("an API request on the public address under the rules", () => {
    const asked = vi.fn();
    beforeEach(() => {
        vi.stubEnv("POLARIS_AUTH_SECRET", SECRET);
        asked.mockReset();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    function decide(action: "pass" | "refuse") {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init: RequestInit) => {
                asked(url, JSON.parse(String(init.body)));
                return Response.json({ action });
            })
        );
    }

    it("is refused when the rules refuse the client", async () => {
        decide("refuse");
        const response = await middleware(apiRequest("/api/files/list"));
        expect(response.status).toBe(403);
        expect(response.headers.get("content-type")).toContain("application/json");
        expect(asked).toHaveBeenCalledTimes(1);
        expect(asked.mock.calls[0]![0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/internal\/public-ip-gate$/);
        expect(asked.mock.calls[0]![1]).toMatchObject({ ip: "203.0.113.50", userAgent: "curl/8.4.0", credential: null });
    });

    it("goes through when the rules let the client in", async () => {
        decide("pass");
        const response = await middleware(new NextRequest("https://203.0.113.10/api/files/list?x=1", {
            headers: { "x-polaris-public-ip": "policy", "x-forwarded-for": "203.0.113.51", "user-agent": "Firefox" }
        }));
        expect(response.status).toBe(200);
        expect(response.headers.get("x-middleware-next")).toBe("1");
    });

    it("leaves the access link exchange reachable, which checks the link itself", async () => {
        decide("refuse");
        const response = await middleware(apiRequest("/api/polaris/ip-access"));
        expect(response.headers.get("x-middleware-next")).toBe("1");
        expect(asked).not.toHaveBeenCalled();
    });

    it("is only matched under the policy router", () => {
        expect(config.matcher).toContainEqual({ source: "/api/:path*", has: [{ type: "header", key: "x-polaris-public-ip", value: "policy" }] });
    });
});
