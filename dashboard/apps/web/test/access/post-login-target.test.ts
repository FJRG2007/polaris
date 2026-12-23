/**
 * Where a finished sign-in is allowed to land.
 *
 * The destination arrives in the address bar, which means it is written by
 * whoever sent the link. A sign-in screen that follows one anywhere is an open
 * redirect: the page a person trusts enough to type a password into hands them
 * on to a site somebody else chose, and the address they checked before typing
 * was this one.
 *
 * So the rule is asserted rather than read: a path on this origin, and nothing
 * else. The case that matters most is `//host`, which looks like a path and is
 * read by every browser as a URL on another site.
 */

import { describe, expect, it } from "vitest";
import { returnTarget, withReturn } from "@/lib/safe-redirect";
import { safeRedirect } from "@/app/oauth/login/post-login-target";
import { signInHref } from "@/lib/safe-redirect";

describe("where a sign-in may send somebody", () => {
    it("keeps a path on this origin", () => {
        expect(safeRedirect("/chat")).toBe("/chat");
        expect(safeRedirect("/tasks?view=board")).toBe("/tasks?view=board");
    });

    it("falls back to the dashboard root when there is nothing to honor", () => {
        expect(safeRedirect(null)).toBe("/");
        expect(safeRedirect(undefined)).toBe("/");
        expect(safeRedirect("")).toBe("/");
    });

    it("refuses another site", () => {
        expect(safeRedirect("https://example.com/steal")).toBe("/");
        expect(safeRedirect("http://example.com")).toBe("/");
    });

    it("refuses a protocol-relative address, which reads as a path and is not one", () => {
        expect(safeRedirect("//example.com")).toBe("/");
        expect(safeRedirect("//example.com/anything")).toBe("/");
    });

    it("refuses anything that is not a path at all", () => {
        expect(safeRedirect("javascript:alert(1)")).toBe("/");
        expect(safeRedirect("chat")).toBe("/");
    });

    it("refuses a backslash or a stripped control character, which a browser turns into //host", () => {
        expect(safeRedirect("/\\example.com")).toBe("/");
        expect(safeRedirect("/\\/example.com")).toBe("/");
        expect(safeRedirect("/\t/example.com")).toBe("/");
        expect(safeRedirect("/\n/example.com")).toBe("/");
    });

    it("refuses a dot segment that resolves to //host", () => {
        expect(safeRedirect("/.//example.com")).toBe("/");
        expect(safeRedirect("/..//example.com")).toBe("/");
        expect(safeRedirect("/a/..//example.com")).toBe("/");
        expect(safeRedirect("/./\\example.com")).toBe("/");
    });

    it("returns the resolved path, not the raw input", () => {
        expect(safeRedirect("/drive#section")).toBe("/drive#section");
        expect(safeRedirect("/a/../chat")).toBe("/chat");
    });
});

describe("a public link that asks for an account", () => {
    it("sends the reader to sign in and back to the link", () => {
        expect(signInHref("/r/abc123")).toBe("/oauth/login?redirect=%2Fr%2Fabc123");
    });

    it("never carries a destination off this origin", () => {
        expect(signInHref("//evil.example")).toBe("/oauth/login?redirect=%2F");
    });
});

describe("the way back through a sign-in gate", () => {
    it("joins an address with or without a query of its own", () => {
        expect(withReturn("/oauth/lock", "/a?code=B")).toBe("/oauth/lock?redirect=%2Fa%3Fcode%3DB");
        expect(withReturn("/oauth/login?expired=1", "/a")).toBe(
            "/oauth/login?expired=1&redirect=%2Fa"
        );
    });

    it("adds nothing for the root, no screen, or another origin", () => {
        for (const back of ["/", null, "//evil.example", "https://evil.example"])
            expect(withReturn("/oauth/lock", back)).toBe("/oauth/lock");
    });

    it("reads a page's own redirect by the same rule", () => {
        expect(returnTarget("/a?code=B")).toBe("/a?code=B");
        for (const value of [undefined, ["/a", "/b"], "//evil.example"])
            expect(returnTarget(value)).toBe("/");
    });
});
