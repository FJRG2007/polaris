/**
 * An access link pasted as the address of a Polaris reached on its bare public
 * IP (BUG-0320): read as the address plus the token, the credential sent only
 * to that address, its CA pinned to that address only, and a domain offered in
 * place of the address once the instance has one.
 */

import { describe, expect, it } from "vitest";
import { domainToOffer, ipAccessHeaderFor, ipAccessPinScope, parseAccessLink } from "@/shared/access-link";

const TOKEN = `a1.1800000000000.1800003600000.abcdefgh1234.${"A".repeat(43)}`;
const CA = "ab".repeat(32);

describe("an access link", () => {
    it("reads as the address, the token and the CA", () => {
        expect(parseAccessLink(`  https://203.0.113.10/oauth/setup?access=${TOKEN}&ca=${CA.toUpperCase()}  `)).toEqual({
            origin: "https://203.0.113.10",
            token: TOKEN,
            ca: CA
        });
        expect(parseAccessLink(`https://203.0.113.10:8443/oauth/setup?access=${TOKEN}`)).toEqual({ origin: "https://203.0.113.10:8443", token: TOKEN, ca: null });
    });

    it("is nothing for an address, another path, plain http, a name or a malformed token", () => {
        expect(parseAccessLink("https://203.0.113.10")).toBeNull();
        expect(parseAccessLink(`https://203.0.113.10/home?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink(`http://203.0.113.10/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink(`https://polaris.example.com/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink("https://203.0.113.10/oauth/setup?access=a1.forged")).toBeNull();
        expect(parseAccessLink(`https://203.0.113.300/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink(`https://user:pass@203.0.113.10/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink("not a link")).toBeNull();
    });

    it("drops a CA that is not a SHA-256", () => {
        expect(parseAccessLink(`https://203.0.113.10/oauth/setup?access=${TOKEN}&ca=xyz`)?.ca).toBeNull();
    });
});

describe("the kept credential", () => {
    const entries = { "https://203.0.113.10": { credential: "v2.cred", ca: CA } };

    it("goes only to the address it was kept for", () => {
        expect(ipAccessHeaderFor("https://203.0.113.10/api/polaris/identity", entries)).toEqual({ "X-Polaris-Ip-Access": "v2.cred" });
        expect(ipAccessHeaderFor("https://203.0.113.11/api/polaris/identity", entries)).toBeNull();
        expect(ipAccessHeaderFor("https://203.0.113.10:8443/", entries)).toBeNull();
        expect(ipAccessHeaderFor("nonsense", entries)).toBeNull();
    });

    it("pins the link's CA to that address only", () => {
        expect(ipAccessPinScope("203.0.113.10", entries)).toEqual({ hosts: ["203.0.113.10"], pins: [CA] });
        expect(ipAccessPinScope("203.0.113.11", entries)).toBeNull();
        expect(ipAccessPinScope("203.0.113.10", { "https://203.0.113.10": { credential: "v2.cred", ca: null } })).toBeNull();
    });
});

describe("the domain offered instead", () => {
    it("is offered for an address with a public name, and never in place of a name", () => {
        expect(domainToOffer("https://203.0.113.10", "Polaris.Example.com.")).toBe("https://polaris.example.com");
        expect(domainToOffer("https://203.0.113.10", null)).toBeNull();
        expect(domainToOffer("https://203.0.113.10", "203.0.113.20")).toBeNull();
        expect(domainToOffer("https://203.0.113.10", "not a name")).toBeNull();
        expect(domainToOffer("https://polaris.example.org", "polaris.example.com")).toBeNull();
    });
});
