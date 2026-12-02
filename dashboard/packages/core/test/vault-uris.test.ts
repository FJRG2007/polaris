/**
 * Which pages a saved address covers, where the answer is a password typed in.
 *
 * Pinned here for the case that went wrong: an address saved by IP under the
 * default site match. Its "base domain" was the last two octets, so a login for
 * the router at `10.0.1.1` was offered on any host ending in `.1.1`.
 */

import { describe, expect, it } from "vitest";
import { URI_MATCH_DOMAIN } from "../src/vault.js";
import { baseDomain, uriMatches } from "../src/vault-uris.js";

describe("baseDomain", () => {
    it("keeps the last two labels of a name", () => {
        expect(baseDomain("accounts.example.com")).toBe("example.com");
        expect(baseDomain("login.example.co.uk")).toBe("example.co.uk");
    });

    it("reads the public suffix list, not the last labels", () => {
        // www, the bare name and an account subdomain are one site.
        expect(baseDomain("www.brand.example")).toBe("brand.example");
        expect(baseDomain("brand.example")).toBe("brand.example");
        expect(baseDomain("account.brand.example")).toBe("brand.example");
        expect(baseDomain("shop.example.com.br")).toBe("example.com.br");
        expect(baseDomain("www.example.com.")).toBe("example.com");
    });

    it("keeps two people's pages on a shared host apart", () => {
        expect(baseDomain("ana.github.io")).toBe("ana.github.io");
        expect(baseDomain("luis.github.io")).toBe("luis.github.io");
    });

    it("keeps a name the list cannot place whole", () => {
        expect(baseDomain("localhost")).toBe("localhost");
        expect(baseDomain("nas")).toBe("nas");
    });

    it("keeps an IP address whole", () => {
        expect(baseDomain("10.0.1.1")).toBe("10.0.1.1");
        expect(baseDomain("[::1]")).toBe("[::1]");
    });
});

describe("uriMatches under the site match", () => {
    it("still covers a subdomain of a saved name", () => {
        expect(
            uriMatches(
                "https://example.com",
                URI_MATCH_DOMAIN,
                "https://accounts.example.com/login"
            )
        ).toBe(true);
        expect(uriMatches("https://example.com", null, "https://evil-example.com/")).toBe(false);
    });

    it("covers the bare name and every subdomain of a login saved for www", () => {
        for (const page of [
            "https://brand.example/",
            "https://www.brand.example/es/login",
            "https://account.brand.example/sign-in?next=%2F"
        ]) {
            expect(uriMatches("https://www.brand.example", null, page)).toBe(true);
        }
        expect(
            uriMatches("https://www.brand.example", null, "https://brand.example.evil.example/")
        ).toBe(false);
    });

    it("does not hand one shared-host page's login to another", () => {
        expect(uriMatches("https://ana.github.io", null, "https://luis.github.io/")).toBe(false);
    });

    it("covers only the same address for a login saved by IP", () => {
        expect(uriMatches("http://10.0.1.1", null, "http://10.0.1.1/admin")).toBe(true);
        expect(uriMatches("http://10.0.1.1", null, "http://10.9.1.1/")).toBe(false);
        expect(uriMatches("http://10.0.1.1", null, "http://203.0.1.1/")).toBe(false);
        expect(uriMatches("10.0.1.1", URI_MATCH_DOMAIN, "http://172.16.1.1:8080/")).toBe(false);
    });
});
