/** Which source addresses an inform is accepted from. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/host-address", () => ({ getHostLanIps: async () => ["192.168.88.10"] }));

const { edgeSource, lanSource, lanSubnets } = await import("@/lib/router/equipment/inform/source");

const allowed = lanSubnets(["192.168.88.10", "192.168.88.11", "8.8.8.8"]);
const bridges = ["172.18.0.0/16"];

describe("inform source", () => {
    it("allows the /24 around each LAN address of the host, nothing public", () => {
        expect(allowed).toEqual(["192.168.88.0/24"]);
    });

    it("accepts a device on the host's segment", () => {
        expect(lanSource("192.168.88.20", allowed, bridges)).toBe("192.168.88.20");
    });

    it("refuses an app container on the edge's shared network, which the dashboard is not on", () => {
        expect(lanSource("172.20.0.3", allowed, bridges)).toBeNull();
    });

    it("refuses the dashboard's own networks, the relay, loopback, another segment and IPv6", () => {
        for (const source of [
            "172.18.0.1",
            "10.213.254.5",
            "127.0.0.1",
            "192.168.89.20",
            "fd00::1",
            "8.8.8.8",
            ""
        ])
            expect(lanSource(source, allowed, bridges)).toBeNull();
    });

    it("refuses a dashboard network that happens to overlap the LAN segment", () => {
        expect(lanSource("192.168.88.20", allowed, ["192.168.88.0/24"])).toBeNull();
    });

    it("reads the one hop the edge wrote, and nothing a client chained", () => {
        const headers = (real: string, forwarded: string) =>
            new Headers({ "x-real-ip": real, "x-forwarded-for": forwarded });
        expect(edgeSource(headers("192.168.88.20", "192.168.88.20"))).toBe("192.168.88.20");
        expect(edgeSource(headers("192.168.88.20", "192.168.88.20, 172.20.0.3"))).toBeNull();
        expect(edgeSource(headers("192.168.88.20", "192.168.88.21"))).toBeNull();
        expect(edgeSource(new Headers({ "x-real-ip": "192.168.88.20" }))).toBeNull();
    });
});
