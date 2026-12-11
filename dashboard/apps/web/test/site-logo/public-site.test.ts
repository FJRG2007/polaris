/**
 * Which site a logo is asked of, from what a screen holds.
 *
 * A saved login's address is whatever somebody typed - `www.brand.example`, a full
 * link, a host with a port - and a sender is an email address. All of them have
 * to come down to the one host the logo is cached under, and a name on the
 * local network or a bare address must never be asked for at all.
 */

import { describe, expect, it } from "vitest";
import { isPublicSite, siteHost } from "@polaris/core/site-host";

describe("isPublicSite", () => {
    it("takes public names", () => {
        for (const host of ["github.com", "accounts.google.com", "lan-192-168-1-2.example.com"]) {
            expect(isPublicSite(host), host).toBe(true);
        }
    });

    it("never an address or a name on the local network", () => {
        const local = [
            "192.168.1.142",
            "10.0.0.1",
            "[fe80::1]",
            "fe80::1",
            "polaris.local",
            "router.lan",
            "nas.home.arpa",
            "printer.internal",
            "app.localhost",
            "nas",
            "POLARIS.LOCAL",
            ""
        ];
        for (const host of local) expect(isPublicSite(host), host).toBe(false);
    });
});

describe("siteHost", () => {
    it("reads a host however a login saved it", () => {
        for (const saved of [
            "www.brand.example",
            "WWW.BRAND.EXAMPLE",
            "https://www.brand.example",
            "https://www.brand.example/es/login?next=/",
            "http://www.brand.example:8080/",
            " www.brand.example. "
        ]) {
            expect(siteHost(saved), saved).toBe("www.brand.example");
        }
    });

    it("reads the domain of an email address", () => {
        expect(siteHost("orders@mail.shop.example")).toBe("mail.shop.example");
    });

    it("names no site for an app id, a LAN host or nonsense", () => {
        for (const value of [
            "androidapp://com.lge.app",
            "ssh://git.example.com",
            "https://192.168.1.1/admin",
            "nas.lan",
            "not a host",
            ""
        ]) {
            expect(siteHost(value), value).toBeNull();
        }
    });

    it("gives an internationalized name in the form a fetch needs", () => {
        expect(siteHost("https://bücher.example")).toBe("xn--bcher-kva.example");
    });
});
