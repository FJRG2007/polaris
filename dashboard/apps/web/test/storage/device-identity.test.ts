/**
 * The rule that decides whether a storage's password may go to whatever answers
 * at an address.
 *
 * A name is never proof - two boxes out of the same carton share one, and an
 * impostor copies it first. A hardware address or an SMB server GUID has to
 * agree, and one that disagrees is forgiven only for the two honest changes: the
 * other network port, or a GUID regenerated on restart.
 */

import { describe, expect, it } from "vitest";
import { parseNeighbourTable } from "@/lib/storage-whereabouts/neighbours";
import {
    canConfirm,
    compareIdentity,
    guidIsName,
    mergeIdentity,
    neighbourhoodOf,
    searchSpace,
    normalizeMac,
    readRemembered
} from "@/lib/storage-whereabouts/identity";

const NAS = {
    mac: "00:00:5e:00:53:10",
    serverGuid: "0123456789abcdef0123456789abcdef",
    netbiosName: "OFFICE-NAS"
};

describe("whether it is the same device", () => {
    it("is when the hardware address and the GUID agree", () => {
        expect(compareIdentity(NAS, { ...NAS })).toBe("same");
    });

    it("is on the GUID alone, as in the limited edition with no neighbor table", () => {
        expect(
            compareIdentity(NAS, { serverGuid: NAS.serverGuid, netbiosName: "OFFICE-NAS" })
        ).toBe("same");
    });

    it("is on the hardware address alone", () => {
        expect(compareIdentity(NAS, { mac: "00-00-5E-00-53-10" })).toBe("same");
    });

    it("is not on a matching name alone", () => {
        expect(compareIdentity(NAS, { netbiosName: "office-nas" })).toBe("unknown");
    });

    it("is a different device when everything it says disagrees", () => {
        expect(
            compareIdentity(NAS, {
                mac: "aa:bb:cc:dd:ee:ff",
                serverGuid: "ffffffffffffffffffffffffffff0000",
                netbiosName: "OFFICE-NAS"
            })
        ).toBe("different");
    });

    it("is a different device when only a different name answers", () => {
        expect(compareIdentity(NAS, { netbiosName: "DESKTOP-1" })).toBe("different");
    });

    it("forgives a regenerated GUID when the hardware address and the name agree", () => {
        expect(
            compareIdentity(NAS, { ...NAS, serverGuid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })
        ).toBe("same");
    });

    it("forgives the other network port when the GUID and the name agree", () => {
        expect(compareIdentity(NAS, { ...NAS, mac: "00:00:5e:00:53:11" })).toBe("same");
    });

    it("does not forgive a changed fact under a different name", () => {
        expect(
            compareIdentity(NAS, {
                ...NAS,
                serverGuid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                netbiosName: "OTHER"
            })
        ).toBe("different");
    });

    it("does not know when a GUID changed under the same name and the hardware address was not read", () => {
        expect(
            compareIdentity(NAS, {
                serverGuid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                netbiosName: "OFFICE-NAS"
            })
        ).toBe("unknown");
    });

    it("cannot confirm anything with nothing remembered", () => {
        expect(compareIdentity(null, NAS)).toBe("unknown");
        expect(canConfirm({ netbiosName: "OFFICE-NAS" })).toBe(false);
        expect(canConfirm({ serverGuid: "00000000000000000000000000000000" })).toBe(false);
        expect(canConfirm(NAS)).toBe(true);
    });
});

describe("the pieces", () => {
    it("normalizes hardware addresses and drops the empty ones", () => {
        expect(normalizeMac("00:00:5E:00:53:50")).toBe("00:00:5e:00:53:50");
        expect(normalizeMac("00:00:00:00:00:00")).toBeUndefined();
        expect(normalizeMac("garbage")).toBeUndefined();
    });

    it("reads a stored identity defensively", () => {
        expect(
            readRemembered({ ...NAS, address: "10.0.1.129", seenAt: "2026-10-01T12:00:00.000Z" })
        ).toMatchObject(NAS);
        expect(readRemembered({ mac: "not a mac", address: "x", seenAt: "y" })).toBeNull();
        expect(readRemembered(null)).toBeNull();
    });

    it("merges a fresh observation over what was remembered", () => {
        const merged = mergeIdentity(
            NAS,
            { serverGuid: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" },
            "10.0.1.134",
            new Date(0)
        );
        expect(merged).toMatchObject({
            mac: NAS.mac,
            serverGuid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            netbiosName: "OFFICE-NAS",
            address: "10.0.1.134"
        });
    });

    it("looks through the /24 nearest first, never at itself or past it", () => {
        const order = neighbourhoodOf("10.0.1.129");
        expect(order.slice(0, 4)).toEqual(["10.0.1.130", "10.0.1.128", "10.0.1.131", "10.0.1.127"]);
        expect(order).toHaveLength(253);
        expect(order).not.toContain("10.0.1.129");
        expect(order).not.toContain("10.0.1.0");
        expect(order).not.toContain("10.0.1.255");
    });

    it("looks on the networks the server is on now, the old one last", () => {
        const order = searchSpace("192.168.1.221", ["192.168.10.142"]);
        // The same lease number on the new range is the first thing asked.
        expect(order[0]).toBe("192.168.10.221");
        expect(order).toContain("192.168.1.220");
        expect(order).not.toContain("192.168.1.221");
        expect(order).not.toContain("192.168.10.142");
        expect(order.filter((ip) => ip.startsWith("192.168.10."))).toHaveLength(253);
    });

    it("falls back to the old network when the server's addresses are unknown", () => {
        expect(searchSpace("10.0.1.129", [])).toHaveLength(253);
        expect(searchSpace("10.0.1.129", []).every((ip) => ip.startsWith("10.0.1."))).toBe(true);
        expect(searchSpace("8.8.8.8", [])).toEqual([]);
    });

    it("never sweeps a public network", () => {
        expect(neighbourhoodOf("8.8.8.8")).toEqual([]);
        expect(neighbourhoodOf("nas.example")).toEqual([]);
    });

    it("reads complete neighbor entries and skips the incomplete ones", () => {
        const table = parseNeighbourTable(
            [
                "10.0.1.1 0x2 aa:bb:cc:dd:ee:01",
                "10.0.1.129 0x0 00:00:00:00:00:00",
                "10.0.1.134 0x2 00:00:5E:00:53:50",
                "10.0.1.200 0x6 aa:bb:cc:dd:ee:02",
                "garbage line"
            ].join("\n")
        );
        expect([...table]).toEqual([
            ["10.0.1.1", "aa:bb:cc:dd:ee:01"],
            ["10.0.1.134", "00:00:5e:00:53:50"],
            ["10.0.1.200", "aa:bb:cc:dd:ee:02"]
        ]);
    });
});

/** A UniFi UNAS spells its own name into its GUID, zero-padded to 16 bytes. */
function spelled(name: string): string {
    return Buffer.from(name, "ascii").toString("hex").padEnd(32, "0");
}

const MAC = "6c:63:f8:6e:53:50";

describe("a GUID that is only the device's name", () => {
    const before = { mac: MAC, serverGuid: spelled("unas-pro"), netbiosName: "UNAS-PRO" };
    const after = {
        mac: MAC,
        serverGuid: spelled("unas-63f86e5350"),
        netbiosName: "UNAS-63F86E5350"
    };

    it("is recognized as a name, on either the NetBIOS or the DNS name", () => {
        expect(guidIsName(before)).toBe(true);
        expect(guidIsName({ serverGuid: spelled("unas-pro"), dnsName: "unas-pro.local" })).toBe(
            true
        );
        expect(guidIsName(NAS)).toBe(false);
        expect(guidIsName({ serverGuid: spelled("unas-pro"), netbiosName: "OTHER" })).toBe(false);
    });

    it("counts a name cut at 16 bytes", () => {
        const long = "a-very-long-nas-name";
        expect(guidIsName({ serverGuid: spelled(long.slice(0, 16)), netbiosName: long })).toBe(
            true
        );
    });

    it("does not stop a renamed device with the same hardware address being the same", () => {
        expect(compareIdentity(before, after)).toBe("same");
    });

    it("is not enough to confirm anything on its own", () => {
        expect(canConfirm({ serverGuid: before.serverGuid, netbiosName: "UNAS-PRO" })).toBe(false);
        expect(canConfirm(before)).toBe(true);
    });

    it("still refuses a different device with a real GUID and another hardware address", () => {
        expect(
            compareIdentity(before, {
                mac: "aa:bb:cc:dd:ee:ff",
                serverGuid: "0123456789abcdef0123456789abcdef",
                netbiosName: "UNAS-63F86E5350"
            })
        ).toBe("different");
    });

    it("still refuses another hardware address that copied the name GUID", () => {
        expect(compareIdentity(before, { ...after, mac: "aa:bb:cc:dd:ee:ff" })).toBe("different");
    });

    it("leaves a renamed device without its hardware address unconfirmed", () => {
        const probeOnly = { serverGuid: after.serverGuid, netbiosName: after.netbiosName };
        expect(compareIdentity(before, probeOnly)).toBe("different");
    });
});
