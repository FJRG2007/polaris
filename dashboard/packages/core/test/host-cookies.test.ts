/**
 * Polaris's cookies on the wire: `__Host-` over HTTPS, the old names over plain
 * HTTP, a `__Host-` cookie outranking a tossed one, and the identity cookies a
 * browser still holds under an old name carried over.
 */

import { describe, expect, it } from "vitest";
import {
    cookieStem,
    cookieTransport,
    migrationSetCookies,
    ownedCookie,
    readWireCookies,
    serializeWireCookie,
    wireCookieName,
    wireCookies,
    wireSetCookie
} from "../src/host-cookies.js";

const HTTPS = { https: true, secureFallback: false };
const HTTP = { https: false, secureFallback: false };
const HTTP_SECURE = { https: false, secureFallback: true };

describe("names", () => {
    it("knows Polaris's own cookies and nobody else's", () => {
        expect(ownedCookie("polaris.session_token")).toBe(true);
        expect(ownedCookie("polaris.session_token_multi-abc")).toBe(true);
        expect(ownedCookie("polaris_connection_state")).toBe(true);
        expect(ownedCookie("gh_manifest_state")).toBe(true);
        expect(ownedCookie("polaris-locale")).toBe(false);
        expect(ownedCookie("app_session")).toBe(false);
    });

    it("strips either prefix, in any case", () => {
        expect(cookieStem("__Host-polaris.session_token")).toBe("polaris.session_token");
        expect(cookieStem("__Secure-polaris.session_token")).toBe("polaris.session_token");
        expect(cookieStem("__HOST-polaris.x")).toBe("polaris.x");
        expect(cookieStem("polaris.session_token")).toBe("polaris.session_token");
    });

    it("names a cookie for the transport", () => {
        expect(wireCookieName("polaris.session_token", HTTPS)).toBe("__Host-polaris.session_token");
        expect(wireCookieName("polaris.session_token", HTTP)).toBe("polaris.session_token");
        expect(wireCookieName("polaris.session_token", HTTP_SECURE)).toBe(
            "__Secure-polaris.session_token"
        );
        expect(wireCookieName("app_session", HTTPS)).toBe("app_session");
    });

    it("reads the transport from the proxy, then the URL", () => {
        const headers = (proto?: string) =>
            new Headers(proto ? { "x-forwarded-proto": proto } : {});
        expect(cookieTransport(headers("https"), false).https).toBe(true);
        expect(cookieTransport(headers("https, http"), false).https).toBe(true);
        expect(cookieTransport(headers("http"), false, "https://x.test/").https).toBe(false);
        expect(cookieTransport(headers(), false, "https://x.test/").https).toBe(true);
        expect(cookieTransport(headers(), true, "http://polaris.local/")).toEqual(HTTP_SECURE);
    });
});

describe("reading", () => {
    it("leaves a header with nothing prefixed alone", () => {
        const read = readWireCookies("polaris.session_token=a.b; theme=dark");
        expect(read.changed).toBe(false);
        expect(read.header).toBe("polaris.session_token=a.b; theme=dark");
        expect([...read.legacy]).toEqual([["polaris.session_token", "a.b"]]);
    });

    it("hands the stem the __Host- value and drops a tossed one, whichever comes first", () => {
        for (const header of [
            "polaris.session_token=tossed; __Host-polaris.session_token=real; theme=dark",
            "__Host-polaris.session_token=real; theme=dark; polaris.session_token=tossed",
            "__Secure-polaris.session_token=tossed; __Host-polaris.session_token=real; theme=dark"
        ]) {
            const read = readWireCookies(header);
            expect(read.changed).toBe(true);
            const pairs = read.header!.split("; ");
            expect(pairs.filter((pair) => pair.startsWith("polaris.session_token="))).toEqual([
                "polaris.session_token=real"
            ]);
            expect(pairs).toContain("theme=dark");
            expect(read.header).not.toContain("__Host-");
            expect(read.legacy.size).toBe(0);
        }
    });

    it("prefers __Secure- to the bare name and reports both as old", () => {
        const read = readWireCookies(
            "polaris.trust_device=bare; __Secure-polaris.trust_device=secure"
        );
        expect(read.header).toBe("polaris.trust_device=secure");
        expect(read.legacy.get("polaris.trust_device")).toBe("secure");
    });

    it("keeps every account's cookie once, so none is counted twice", () => {
        const read = readWireCookies(
            "__Host-polaris.session_token_multi-a=1; __Host-polaris.session_token_multi-b=2; polaris.session_token_multi-a=1"
        );
        expect(read.header).toBe(
            "polaris.session_token_multi-a=1; polaris.session_token_multi-b=2"
        );
    });

    it("keeps values exactly as sent", () => {
        const read = readWireCookies("__Host-polaris.session_token=tok%2Bx.sig%3D%3D");
        expect(read.header).toBe("polaris.session_token=tok%2Bx.sig%3D%3D");
    });

    it("leaves somebody else's __Host- cookie under its own name", () => {
        const read = readWireCookies("__Host-Polaris.scope=o; __Host-app=1");
        expect(read.changed).toBe(false);
    });

    it("handles no header", () => {
        expect(readWireCookies(null)).toMatchObject({ header: null, changed: false });
        expect(readWireCookies("")).toMatchObject({ header: null, changed: false });
    });
});

describe("writing", () => {
    const cookie = {
        name: "polaris.session_token",
        value: "tok.sig",
        options: {
            path: "/",
            maxAge: 60,
            httpOnly: true,
            sameSite: "lax" as const,
            domain: "example.com"
        }
    };

    it("goes out as __Host- over HTTPS, Secure, Path=/, no Domain, the old names expired", () => {
        const out = wireCookies({ ...cookie, options: { ...cookie.options, path: "/api" } }, HTTPS);
        const host = out.find((entry) => entry.name === "__Host-polaris.session_token")!;
        expect(host.value).toBe("tok.sig");
        expect(host.options).toMatchObject({ secure: true, path: "/", maxAge: 60, httpOnly: true });
        expect(host.options).not.toHaveProperty("domain");
        const expired = out
            .filter((entry) => entry.options.maxAge === 0)
            .map((entry) => entry.name);
        expect(expired.sort()).toEqual(["__Secure-polaris.session_token", "polaris.session_token"]);
    });

    it("keeps the name it always had over plain HTTP, without a Domain", () => {
        const out = wireCookies(cookie, HTTP);
        expect(out).toHaveLength(1);
        expect(out[0]!.name).toBe("polaris.session_token");
        expect(out[0]!.options).not.toHaveProperty("domain");
        expect(out[0]!.options.secure).toBeUndefined();
    });

    it("keeps __Secure- where the deployment asks for it and HTTPS cannot be seen", () => {
        const out = wireCookies(cookie, HTTP_SECURE);
        expect(out.map((entry) => entry.name)).toEqual(["__Secure-polaris.session_token"]);
        expect(out[0]!.options.secure).toBe(true);
    });

    it("leaves somebody else's cookie alone", () => {
        const foreign = { name: "theme", value: "dark", options: { path: "/" } };
        expect(wireCookies(foreign, HTTPS)).toEqual([foreign]);
    });

    it("rewrites a library's Set-Cookie line the same way", () => {
        const line =
            "polaris.session_token=tok.sig; Max-Age=2592000; Domain=example.com; Path=/; HttpOnly; SameSite=Lax";
        const out = wireSetCookie(line, HTTPS);
        const host = out.find((entry) => entry.startsWith("__Host-"))!;
        expect(host).toMatch(/^__Host-polaris\.session_token=tok\.sig;/);
        expect(host).toContain("Secure");
        expect(host).toContain("Path=/");
        expect(host).toContain("Max-Age=2592000");
        expect(host).not.toMatch(/domain/i);
        expect(out).toContain("polaris.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
        expect(wireSetCookie(line, HTTP)).toEqual([
            "polaris.session_token=tok.sig; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax"
        ]);
        expect(wireSetCookie("theme=dark; Path=/; Domain=example.com", HTTPS)).toEqual([
            "theme=dark; Path=/; Domain=example.com"
        ]);
    });

    it("never writes a Domain for a Polaris cookie, on any transport", () => {
        for (const transport of [HTTPS, HTTP, HTTP_SECURE]) {
            for (const out of wireCookies(cookie, transport)) {
                expect(serializeWireCookie(out)).not.toMatch(/domain/i);
            }
            for (const line of wireSetCookie(
                "polaris.x=1; Domain=.example.com; Path=/",
                transport
            )) {
                expect(line).not.toMatch(/domain/i);
            }
        }
    });
});

describe("carrying old names over", () => {
    it("moves the identity cookies to __Host- over HTTPS and expires the old names", () => {
        const read = readWireCookies(
            "polaris.session_token=s.t; polaris.session_token_multi-a=m.a; polaris.trust_device=d.t; polaris.two_factor=c.t"
        );
        const lines = migrationSetCookies(read, HTTPS);
        expect(lines).toContain(
            "__Host-polaris.session_token=s.t; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
        );
        expect(lines).toContain(
            "__Host-polaris.session_token_multi-a=m.a; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
        );
        expect(lines).toContain(
            "__Host-polaris.trust_device=d.t; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"
        );
        expect(lines).toContain(
            "polaris.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"
        );
        // A challenge is read under its old name until it ends on its own.
        expect(lines.some((line) => line.includes("two_factor"))).toBe(false);
    });

    it("keeps a 'don't remember me' session a browser-session cookie", () => {
        const read = readWireCookies("polaris.session_token=s.t; polaris.dont_remember=true.sig");
        const lines = migrationSetCookies(read, HTTPS);
        const session = lines.find((line) => line.startsWith("__Host-polaris.session_token="))!;
        expect(session).not.toContain("Max-Age");
        const mark = lines.find((line) => line.startsWith("__Host-polaris.dont_remember="))!;
        expect(mark).not.toContain("Max-Age");
    });

    it("leaves a cookie the response writes itself, and does nothing over HTTP", () => {
        const read = readWireCookies("polaris.session_token=s.t");
        expect(migrationSetCookies(read, HTTPS, new Set(["polaris.session_token"]))).toEqual([]);
        expect(migrationSetCookies(read, HTTP)).toEqual([]);
        expect(migrationSetCookies(read, HTTP_SECURE)).toEqual([]);
    });

    it("has nothing to carry once the browser holds __Host-", () => {
        const read = readWireCookies(
            "__Host-polaris.session_token=s.t; polaris.session_token=tossed"
        );
        expect(migrationSetCookies(read, HTTPS)).toEqual([]);
    });
});
