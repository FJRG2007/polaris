/**
 * The middleware hands screens and server actions their Polaris cookies under
 * their stems (`@polaris/core/host-cookies`), and stays off the API, where it
 * would cut upload bodies at `middlewareClientMaxBodySize`. It also hands a
 * browser without one its mark (`lib/device-sessions/browser-mark`).
 */

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";
import { heldOwnCookie } from "@/lib/device-sessions/browser-mark";
import { DBSC_COOKIE, ROTOR_COOKIE } from "@polaris/core/host-cookies";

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

/**
 * The cookies the server believes only under their `__Host-` name (BUG-0388).
 * Stemmed, the session rotor read as missing on every screen, and the session
 * was asked for its second step again on every navigation.
 */
describe("cookies held as sent", () => {
    const ROTOR = `3.${"r".repeat(43)}`;
    const DBSC = `${"1".repeat(13)}.${"d".repeat(43)}`;
    const secure = { https: true, secureFallback: false };

    it("hands a screen the rotor and the DBSC cookie under their __Host- names", () => {
        const forwarded = forwardedCookie(
            `__Host-polaris.session_token=real; __Host-polaris.session_rotor=${ROTOR}; __Host-polaris.dbsc=${DBSC}; __Host-polaris.browser_mark=${MARK}`
        );
        expect(forwarded).toBe(
            `polaris.session_token=real; __Host-polaris.session_rotor=${ROTOR}; __Host-polaris.dbsc=${DBSC}; __Host-polaris.browser_mark=${MARK}`
        );
        expect(heldOwnCookie(forwarded, ROTOR_COOKIE, secure, (value) => value)).toBe(ROTOR);
        expect(heldOwnCookie(forwarded, DBSC_COOKIE, secure, (value) => value)).toBe(DBSC);
    });

    it("hands a server action the same, behind the proxy that reports HTTPS", () => {
        const response = middleware(
            new NextRequest("http://polaris.fixture.test/home", {
                method: "POST",
                headers: {
                    cookie: `__Host-polaris.session_token=real; __Host-polaris.session_rotor=${ROTOR}; __Host-polaris.browser_mark=${MARK}`,
                    "x-forwarded-proto": "https",
                    "next-action": "0123456789abcdef"
                }
            })
        );
        const forwarded = response.headers.get("x-middleware-request-cookie");
        expect(heldOwnCookie(forwarded, ROTOR_COOKIE, secure, (value) => value)).toBe(ROTOR);
    });

    it("never lets a planted rotor beside the real one stand in for it", () => {
        const forwarded = forwardedCookie(
            `polaris.session_rotor=planted; __Host-polaris.session_rotor=${ROTOR}; __Host-polaris.browser_mark=${MARK}`
        );
        expect(heldOwnCookie(forwarded, ROTOR_COOKIE, secure, (value) => value)).toBe(ROTOR);
        const alone = forwardedCookie(
            `polaris.session_rotor=planted; __Host-polaris.browser_mark=${MARK}`
        );
        expect(heldOwnCookie(alone, ROTOR_COOKIE, secure, (value) => value)).toBeNull();
    });

    it("leaves them under their plain names over plain HTTP", () => {
        const forwarded = forwardedCookie(
            `polaris.session_token=a; polaris.session_rotor=${ROTOR}; polaris.browser_mark=${MARK}`,
            "http://polaris.fixture.test"
        );
        expect(forwarded).toBe(
            `polaris.session_token=a; polaris.session_rotor=${ROTOR}; polaris.browser_mark=${MARK}`
        );
        expect(
            heldOwnCookie(
                forwarded,
                ROTOR_COOKIE,
                { https: false, secureFallback: false },
                (v) => v
            )
        ).toBe(ROTOR);
    });
});

describe("middleware return address", () => {
    it("sets the query itself, over whatever the browser sent", () => {
        const ask = (url: string) =>
            middleware(
                new NextRequest(url, { headers: { "x-polaris-query": "?forged=1" } })
            ).headers.get("x-middleware-request-x-polaris-query");
        expect(ask("https://polaris.example/account/cli?code=BCDFGHJK")).toBe("?code=BCDFGHJK");
        expect(ask("https://polaris.example/home") ?? "").toBe("");
    });
});
