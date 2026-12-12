/** Which inform sources count as a device on the LAN. */

import { describe, expect, it } from "vitest";
import { lanSource, ownSubnets } from "@/lib/router/equipment/inform/source";

const BRIDGES = ["172.18.0.0/16", "172.19.0.0/16"];

describe("inform source", () => {
    it("takes a private IPv4 address outside this container's networks", () => {
        expect(lanSource(" 192.168.88.20 ", BRIDGES)).toBe("192.168.88.20");
        expect(lanSource("10.0.5.3", BRIDGES)).toBe("10.0.5.3");
        expect(lanSource("172.16.4.2", BRIDGES)).toBe("172.16.4.2");
    });

    it("refuses a bridge gateway, where a public IPv6 visitor arrives from", () => {
        expect(lanSource("172.18.0.1", BRIDGES)).toBeNull();
        expect(lanSource("172.19.0.7", BRIDGES)).toBeNull();
    });

    it("refuses public, loopback, IPv6, malformed and missing sources", () => {
        for (const source of [
            "8.8.8.8",
            "127.0.0.1",
            "fd00::1",
            "fe80::1",
            "::1",
            "nope",
            "",
            null,
            undefined
        ])
            expect(lanSource(source, BRIDGES)).toBeNull();
    });

    it("reads its own subnets as CIDRs, loopback left out", () => {
        for (const cidr of ownSubnets()) {
            expect(cidr).toMatch(/^\d+\.\d+\.\d+\.\d+\/\d+$/);
            expect(cidr.startsWith("127.")).toBe(false);
        }
    });
});
