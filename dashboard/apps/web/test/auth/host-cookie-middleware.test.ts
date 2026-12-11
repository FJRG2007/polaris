/**
 * The middleware hands screens and server actions their Polaris cookies under
 * their stems (`@polaris/core/host-cookies`), and stays off the API, where it
 * would cut upload bodies at `middlewareClientMaxBodySize`. It also hands a
 * browser without one its mark (`lib/device-sessions/browser-mark`).
 */

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";

/** A mark the browser already holds, so these requests mint none. */
const MARK = "m".repeat(43);

function respond(cookie: string, origin = "https://polaris.fixture.test") {
    return middleware(new NextRequest(`${origin}/home`, { headers: { cookie } }));
}

function forwardedCookie(cookie: string, origin?: string): string | null {
    return respond(cookie, origin).headers.get("x-middleware-request-cookie");
}

describe("middleware cookies", () => {
    it("forwards the __Host- session under its stem and drops a tossed one", () => {
        const forwarded = forwardedCookie(
            `polaris.session_token=tossed; __Host-polaris.session_token=real; theme=dark; __Host-polaris.browser_mark=${MARK}`
        );
        expect(forwarded).toBe(
            `polaris.session_token=real; theme=dark; __Host-polaris.browser_mark=${MARK}`
        );
    });

    it("leaves a header with nothing to translate as it was", () => {
        expect(
            forwardedCookie(
                `polaris.session_token=a; theme=dark; polaris.browser_mark=${MARK}`,
                "http://polaris.fixture.test"
            )
        ).toBe(`polaris.session_token=a; theme=dark; polaris.browser_mark=${MARK}`);
    });

    it("is not run for the API", () => {
        const matcher = new RegExp(`^${config.matcher[0]}$`);
        expect(matcher.test("/home")).toBe(true);
        expect(matcher.test("/oauth/reset")).toBe(true);
        expect(matcher.test("/api/drive/upload")).toBe(false);
        expect(matcher.test("/api/auth/get-session")).toBe(false);
    });
});

describe("the browser's mark", () => {
    it("is minted once for a browser without one, HttpOnly, and handed to the same request", () => {
        const response = respond("polaris.session_token=a");
        const forwarded = response.headers.get("x-middleware-request-cookie") ?? "";
        const minted = /__Host-polaris\.browser_mark=([A-Za-z0-9_-]{43})/.exec(forwarded)?.[1];
        expect(minted).toBeDefined();
        const set = response.cookies.get("__Host-polaris.browser_mark");
        expect(set?.value).toBe(minted);
        expect(set?.httpOnly).toBe(true);
        expect(set?.secure).toBe(true);
    });

    it("is a different value for every browser", () => {
        const first = respond("").cookies.get("__Host-polaris.browser_mark")?.value;
        const second = respond("").cookies.get("__Host-polaris.browser_mark")?.value;
        expect(first).toBeTruthy();
        expect(first).not.toBe(second);
    });

    it("is kept, never re-minted, when the browser holds one", () => {
        expect(
            respond(`__Host-polaris.browser_mark=${MARK}`).cookies.get(
                "__Host-polaris.browser_mark"
            )
        ).toBeUndefined();
    });

    it("replaces a value it did not make", () => {
        const response = respond("polaris.browser_mark=forged");
        const set = response.cookies.get("__Host-polaris.browser_mark")?.value;
        expect(set).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(response.headers.get("x-middleware-request-cookie")).toBe(
            `__Host-polaris.browser_mark=${set}`
        );
    });

    it("over HTTPS replaces a well-formed mark held under any name but __Host-", () => {
        const planted = "p".repeat(43);
        const response = respond(`polaris.browser_mark=${planted}`);
        const set = response.cookies.get("__Host-polaris.browser_mark")?.value;
        expect(set).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(set).not.toBe(planted);
        expect(response.headers.get("x-middleware-request-cookie")).toBe(
            `__Host-polaris.browser_mark=${set}`
        );
    });

    it("keeps the __Host- mark over one planted beside it", () => {
        const response = respond(
            `polaris.browser_mark=${"p".repeat(43)}; __Host-polaris.browser_mark=${MARK}`
        );
        expect(response.cookies.get("__Host-polaris.browser_mark")).toBeUndefined();
        expect(response.headers.get("x-middleware-request-cookie")).toBe(
            `__Host-polaris.browser_mark=${MARK}`
        );
    });
});
