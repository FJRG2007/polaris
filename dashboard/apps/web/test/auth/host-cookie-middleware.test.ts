/**
 * The middleware hands screens and server actions their Polaris cookies under
 * their stems (`@polaris/core/host-cookies`), and stays off the API, where it
 * would cut upload bodies at `middlewareClientMaxBodySize`.
 */

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "@/middleware";

function forwardedCookie(cookie: string): string | null {
    const response = middleware(
        new NextRequest("https://polaris.fixture.test/home", { headers: { cookie } })
    );
    return response.headers.get("x-middleware-request-cookie");
}

describe("middleware cookies", () => {
    it("forwards the __Host- session under its stem and drops a tossed one", () => {
        const forwarded = forwardedCookie(
            "polaris.session_token=tossed; __Host-polaris.session_token=real; theme=dark"
        );
        expect(forwarded).toBe("polaris.session_token=real; theme=dark");
    });

    it("leaves a header with nothing to translate as it was", () => {
        const response = middleware(
            new NextRequest("http://polaris.local/home", {
                headers: { cookie: "polaris.session_token=a; theme=dark" }
            })
        );
        const overridden = response.headers.get("x-middleware-override-headers") ?? "";
        expect(overridden.split(",")).not.toContain("cookie");
    });

    it("is not run for the API", () => {
        const matcher = new RegExp(`^${config.matcher[0]}$`);
        expect(matcher.test("/home")).toBe(true);
        expect(matcher.test("/oauth/reset")).toBe(true);
        expect(matcher.test("/api/drive/upload")).toBe(false);
        expect(matcher.test("/api/auth/get-session")).toBe(false);
    });
});
