/**
 * The venue server's LAN addresses: private IPv4 and `.local` over https only,
 * IPs first, public names and plain http left out.
 */

import { describe, expect, it } from "vitest";
import { autoMoveTarget, classifyReach, internetOrigin, isLanOrigin, lanOrigins, linkAddress, moveTarget, onVenueCertificate } from "@polaris-app/hospitality/src/model/lan-address";

describe("hospitality LAN address", () => {
    it("keeps private and .local https origins, IPs first", () => {
        expect(lanOrigins(["https://pos.example.com", "https://polaris.local/", "https://192.168.1.20", "http://10.0.0.2", "https://8.8.8.8", 3, "https://172.20.1.1"])).toEqual(["https://192.168.1.20", "https://172.20.1.1", "https://polaris.local"]);
    });

    it("refuses what is not a LAN origin", () => {
        expect(isLanOrigin("https://172.32.0.1")).toBe(false);
        expect(isLanOrigin("not a url")).toBe(false);
        expect(linkAddress("https://192.168.1.20")).toBe("https://192.168.1.20/hospitality-link");
    });

    it("puts the LAN name under the domain last: it needs public DNS", () => {
        expect(lanOrigins(["https://lan-192-168-1-5.example.com", "https://polaris.local", "https://192.168.1.5"])).toEqual(["https://192.168.1.5", "https://polaris.local", "https://lan-192-168-1-5.example.com"]);
    });

    it("names the internet address with the Polaris domain, whatever address the page is on (BUG-0105)", () => {
        const addresses = ["https://polaris.example.com", "https://lan-192-168-1-5.example.com", "https://192.168.1.5", "https://polaris.local"];
        expect(internetOrigin(addresses, "https://192.168.1.5")).toBe("https://polaris.example.com");
        expect(internetOrigin(addresses, "https://polaris.example.com")).toBe("https://polaris.example.com");
        // An instance that lists nothing: the page's own public origin, never a LAN one.
        expect(internetOrigin([], "https://pos.example.org")).toBe("https://pos.example.org");
        expect(internetOrigin([], "https://192.168.1.5")).toBeNull();
    });
});

/**
 * BUG-0192: the Devices tab said "Not reached here" for the bare IP and
 * `polaris.local` while both worked. A browser reports a certificate it does not
 * trust exactly like an address that is not there, so an address on the venue
 * certificate that does not answer is "not confirmed", never "not reached".
 */
describe("what the Devices tab says about each address", () => {
    const DOMAIN = "https://polaris.example.com";
    const IP = "https://192.168.1.5";
    const MDNS = "https://polaris.local";
    const LAN = "https://lan-192-168-1-5.example.com";
    const all = [DOMAIN, IP, MDNS, LAN];
    const silent = { kind: "unreachable", certificate: false } as const;

    it("tells the venue certificate apart from the LAN name on a public one", () => {
        expect(onVenueCertificate(IP)).toBe(true);
        expect(onVenueCertificate(MDNS)).toBe(true);
        expect(onVenueCertificate(LAN)).toBe(false);
        expect(onVenueCertificate(DOMAIN)).toBe(false);
    });

    it("never calls a silent venue-certificate address unreached while the browser may not trust it (the reported case)", () => {
        const reach = classifyReach(all, { [IP]: silent, [MDNS]: silent, [LAN]: { kind: "same" } }, DOMAIN);
        expect(reach).toEqual({ [DOMAIN]: "ok", [IP]: "certificate", [MDNS]: "certificate", [LAN]: "ok" });
    });

    it("calls a silent address on a public certificate unreached: a certificate cannot be why", () => {
        expect(classifyReach(all, { [LAN]: silent }, DOMAIN)[LAN]).toBe("unreachable");
    });

    it("calls a silent venue-certificate address unreached once another proved this browser trusts that certificate", () => {
        const reach = classifyReach(all, { [IP]: { kind: "same" }, [MDNS]: silent }, DOMAIN);
        expect(reach[IP]).toBe("ok");
        expect(reach[MDNS]).toBe("unreachable");
    });

    it("counts a page open on a venue-certificate address as that trust", () => {
        const reach = classifyReach(all, { [MDNS]: silent }, IP);
        expect(reach[IP]).toBe("ok");
        expect(reach[MDNS]).toBe("unreachable");
    });

    it("says a certificate failure is one when the runtime can tell", () => {
        expect(classifyReach(all, { [LAN]: { kind: "unreachable", certificate: true } }, DOMAIN)[LAN]).toBe("certificate");
    });

    it("says another server answers, rather than unreached, when the proof fails", () => {
        expect(classifyReach(all, { [IP]: { kind: "different" } }, DOMAIN)[IP]).toBe("other");
    });

    it("keeps checking what has no answer yet, and the page's own address needs none", () => {
        expect(classifyReach(all, {}, DOMAIN)).toEqual({ [DOMAIN]: "ok", [IP]: "checking", [MDNS]: "checking", [LAN]: "checking" });
    });

    it("moves to the proven address the browser trusts with no setup first", () => {
        const lan = lanOrigins(all);
        expect(moveTarget(lan, { [IP]: "ok", [MDNS]: "ok", [LAN]: "ok" })).toBe(LAN);
        expect(moveTarget(lan, { [IP]: "ok", [MDNS]: "certificate", [LAN]: "unreachable" })).toBe(IP);
        expect(moveTarget(lan, { [IP]: "certificate", [MDNS]: "certificate", [LAN]: "unreachable" })).toBeNull();
    });
});

/**
 * A pairing link opened on the Polaris domain sent the device to
 * `lan-192-168-...` on its own. It stays on the address it was opened from;
 * the LAN is used only when the device chose it, or when there is no domain.
 */
describe("whether a device leaves the address it was opened from", () => {
    const IP = "https://192.168.1.5";
    const LAN = "https://lan-192-168-1-5.example.com";
    const lan = [IP, LAN];
    const reach = { [IP]: "ok", [LAN]: "ok" } as const;

    it("stays on the domain it was opened from, even with a proven LAN address", () => {
        expect(autoMoveTarget("https://polaris.example.com", lan, reach, false)).toBeNull();
    });

    it("moves when the device chose the local network", () => {
        expect(autoMoveTarget("https://polaris.example.com", lan, reach, true)).toBe(LAN);
    });

    it("moves when it was opened on a bare address with no domain to keep", () => {
        expect(autoMoveTarget("https://203.0.113.7", lan, reach, false)).toBe(LAN);
        expect(autoMoveTarget("http://localhost:3000", lan, reach, false)).toBe(LAN);
    });

    it("never moves a page already on a LAN address, nor to one that did not answer", () => {
        expect(autoMoveTarget(IP, lan, reach, true)).toBeNull();
        expect(autoMoveTarget("https://polaris.example.com", lan, { [IP]: "unreachable", [LAN]: "certificate" }, true)).toBeNull();
    });
});
