/**
 * An access link pasted as the address of a Polaris reached on its bare public
 * IP (BUG-0320): read as the address plus the token, the credential sent only to
 * that address, and the domain offered in place of the address.
 */

import { readOrigin } from "@/lib/address";
import { describe, expect, it } from "vitest";
import { domainToOffer, ipAccessHeaderFor, parseAccessLink } from "@/lib/access-link-parse";

const TOKEN = `a1.1800000000000.1800003600000.abcdefgh1234.${"A".repeat(43)}`;
const LINK = `https://203.0.113.10/oauth/setup?access=${TOKEN}&ca=${"ab".repeat(32)}`;

describe("an access link", () => {
    it("reads as the address and the token, and the address field reads its origin", () => {
        expect(parseAccessLink(`  ${LINK}  `)).toEqual({ origin: "https://203.0.113.10", token: TOKEN });
        expect(readOrigin(LINK)).toBe("https://203.0.113.10");
    });

    it("is nothing for an address, another path, plain http, a name or a malformed token", () => {
        expect(parseAccessLink("https://203.0.113.10")).toBeNull();
        expect(parseAccessLink(`https://203.0.113.10/home?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink(`http://203.0.113.10/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink(`https://polaris.example.com/oauth/setup?access=${TOKEN}`)).toBeNull();
        expect(parseAccessLink("https://203.0.113.10/oauth/setup?access=a1.forged")).toBeNull();
        expect(parseAccessLink("polaris.example.com")).toBeNull();
    });
});

describe("the kept credential", () => {
    it("goes only to the address it was kept for", () => {
        const entries = { "https://203.0.113.10": "v2.cred" };
        expect(ipAccessHeaderFor("https://203.0.113.10/api/polaris/identity", entries)).toEqual({ "X-Polaris-Ip-Access": "v2.cred" });
        expect(ipAccessHeaderFor("https://203.0.113.11/", entries)).toBeNull();
        expect(ipAccessHeaderFor("not a url", entries)).toBeNull();
    });
});

describe("the domain offered instead", () => {
    it("is offered for an address with a public name, never in place of a name", () => {
        expect(domainToOffer("https://203.0.113.10", "Polaris.Example.com")).toBe("https://polaris.example.com");
        expect(domainToOffer("https://203.0.113.10", null)).toBeNull();
        expect(domainToOffer("https://203.0.113.10", "203.0.113.20")).toBeNull();
        expect(domainToOffer("https://polaris.example.org", "polaris.example.com")).toBeNull();
    });
});
