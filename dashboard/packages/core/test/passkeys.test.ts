import { describe, expect, it } from "vitest";
import {
    passkeyHosts,
    passkeyNameKey,
    passkeyRelatedOrigins,
    passkeyRelyingPartyId,
    RELATED_ORIGIN_LABEL_LIMIT
} from "../src/passkeys.js";

describe("passkeyRelyingPartyId", () => {
    it("keeps a domain, a LAN name, and a bare label", () => {
        expect(passkeyRelyingPartyId("polaris.example.com")).toBe("polaris.example.com");
        expect(passkeyRelyingPartyId("polaris.local")).toBe("polaris.local");
        expect(passkeyRelyingPartyId("localhost")).toBe("localhost");
    });

    it("drops the parts of an address that are not the relying party", () => {
        expect(passkeyRelyingPartyId("https://Polaris.Local:3000/account")).toBe("polaris.local");
        expect(passkeyRelyingPartyId("  polaris.local.  ")).toBe("polaris.local");
        expect(passkeyRelyingPartyId("polaris.local:8443")).toBe("polaris.local");
    });

    it("refuses an address that is not a name", () => {
        expect(passkeyRelyingPartyId("10.0.1.40")).toBeNull();
        expect(passkeyRelyingPartyId("http://10.0.1.40:3000")).toBeNull();
        expect(passkeyRelyingPartyId("[::1]:3000")).toBeNull();
        expect(passkeyRelyingPartyId("-polaris.local")).toBeNull();
        expect(passkeyRelyingPartyId("pola ris.local")).toBeNull();
        expect(passkeyRelyingPartyId("")).toBeNull();
        expect(passkeyRelyingPartyId(null)).toBeNull();
    });
});

describe("passkeyNameKey", () => {
    it("treats names a person could not tell apart as the same name", () => {
        // The field on the screen and the ceremony on the server both compare
        // through this, so they cannot disagree about what a duplicate is.
        expect(passkeyNameKey("  iPhone ")).toBe(passkeyNameKey("iphone"));
        expect(passkeyNameKey("Work  Laptop")).toBe(passkeyNameKey("work laptop"));
    });

    it("keeps genuinely different names apart", () => {
        expect(passkeyNameKey("iPhone")).not.toBe(passkeyNameKey("iPad"));
        expect(passkeyNameKey("Laptop 1")).not.toBe(passkeyNameKey("Laptop 2"));
    });
});

describe("passkeyRelatedOrigins", () => {
    const MAIN = "polaris.example.com";

    it("lists the instance's other hosts as HTTPS origins, in the order given", () => {
        expect(
            passkeyRelatedOrigins(MAIN, ["example.onpolaris.app", "polaris.example.net"])
        ).toEqual(["https://example.onpolaris.app", "https://polaris.example.net"]);
    });

    it("leaves out what the main host already covers and what no browser accepts", () => {
        expect(
            passkeyRelatedOrigins(MAIN, [
                MAIN,
                "files.polaris.example.com",
                "polaris.local",
                "polaris",
                "localhost",
                "10.0.1.40",
                "polaris.example.net:8443",
                "Polaris.Example.NET",
                "polaris.example.net"
            ])
        ).toEqual(["https://polaris.example.net"]);
    });

    it("stops at the label limit the way the browser reads the list", () => {
        const hosts = [
            "a.site-1.com",
            "b.site-2.com",
            "c.site-3.com",
            "d.site-4.com",
            "e.site-5.com"
        ];
        const listed = passkeyRelatedOrigins(MAIN, [
            ...hosts,
            "f.site-6.com",
            // A label already counted always fits, past the limit or not.
            "other.site-1.com",
            "site-1.co.uk"
        ]);
        expect(RELATED_ORIGIN_LABEL_LIMIT).toBe(5);
        expect(listed).toEqual([
            ...hosts.map((host) => `https://${host}`),
            "https://other.site-1.com",
            "https://site-1.co.uk"
        ]);
        expect(listed).not.toContain("https://f.site-6.com");
    });

    it("counts a private suffix's name as its own label", () => {
        // ts.net is on the private list: each tailnet is its own site.
        expect(passkeyRelatedOrigins(MAIN, ["box.tail0000.ts.net"])).toEqual([
            "https://box.tail0000.ts.net"
        ]);
    });

    it("lists nothing for an instance with one host", () => {
        expect(passkeyRelatedOrigins(MAIN, [MAIN])).toEqual([]);
        expect(passkeyRelatedOrigins(MAIN, [])).toEqual([]);
    });
});

describe("passkeyHosts", () => {
    const MAIN = "polaris.example.com";
    const LIVE = [MAIN, "files.polaris.example.com", "polaris.local", "example.onpolaris.app"];

    it("gives a main-host passkey every host, split by what it needs", () => {
        expect(passkeyHosts(MAIN, MAIN, LIVE)).toEqual({
            own: [MAIN, "files.polaris.example.com"],
            related: ["example.onpolaris.app"]
        });
    });

    it("keeps a passkey made on another address to that address", () => {
        expect(passkeyHosts("polaris.local", MAIN, LIVE)).toEqual({
            own: ["polaris.local"],
            related: []
        });
    });

    it("binds every passkey to its own host when there is no main host", () => {
        expect(passkeyHosts(MAIN, null, LIVE)).toEqual({ own: [MAIN], related: [] });
    });
});
