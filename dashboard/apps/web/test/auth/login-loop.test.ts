import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { LOGIN_LOOP_LIMIT, loginHit } from "@/lib/login-loop";

vi.mock("@/lib/public-ip-access-token", async (actual) => ({
    ...(await actual<object>())
}));

const { middleware } = await import("@/middleware");

/** One browser going to the sign-in screen, keeping the cookies it is handed. */
function browser(headers: Record<string, string>) {
    let held = "";
    return async (path: string) => {
        const response = (await middleware(
            new NextRequest(`https://polaris.fixture.test${path}`, {
                headers: { ...headers, ...(held ? { cookie: `polaris.login_loop=${held}` } : {}) }
            })
        ))!;
        const next = response.cookies.get("polaris.login_loop")?.value;
        if (next !== undefined) held = encodeURIComponent(next);
        return response.headers.get("x-middleware-request-x-polaris-login-loop");
    };
}

const NAVIGATION = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

describe("the sign-in loop breaker", () => {
    it("trips on the same destination over and over, then starts again", async () => {
        const go = browser({ ...NAVIGATION, "sec-fetch-site": "same-origin" });
        for (let hit = 1; hit < LOGIN_LOOP_LIMIT; hit++)
            expect(await go("/oauth/login?redirect=%2Fdrive")).toBeNull();
        expect(await go("/oauth/login?redirect=%2Fdrive")).toBe("end");
    });

    it("never ends a session for a chain another site started", async () => {
        const go = browser({ ...NAVIGATION, "sec-fetch-site": "cross-site" });
        let verdict: string | null = null;
        for (let hit = 1; hit <= LOGIN_LOOP_LIMIT; hit++) verdict = await go("/oauth/login");
        expect(verdict).toBe("show");
    });

    it("does not believe the header from a browser, or count scripts and adds", async () => {
        const forged = browser({ ...NAVIGATION, "x-polaris-login-loop": "end" });
        expect(await forged("/oauth/login")).toBeNull();
        for (const [headers, path] of [
            [{ "sec-fetch-mode": "cors" }, "/oauth/login"],
            [NAVIGATION, "/oauth/login?add=1"]
        ] as const) {
            const go = browser(headers);
            for (let hit = 0; hit < LOGIN_LOOP_LIMIT * 2; hit++) expect(await go(path)).toBeNull();
        }
    });

    it("forgets other destinations and old hits", () => {
        const first = loginHit(undefined, "/a", null, 0);
        expect(loginHit(first.cookie!, "/b", null, 1).cookie).toMatch(/^1\|/);
        expect(loginHit(first.cookie!, "/a", null, 60_000).cookie).toMatch(/^1\|/);
        expect(loginHit(first.cookie!, "/a", null, 1).cookie).toMatch(/^2\|/);
    });
});
