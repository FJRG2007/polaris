/** The inform endpoint as the edge calls it: LAN sources only, its marker on every answer. */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/setting-store", () => ({
    forgetSettingReads: () => undefined,
    getSetting: async () => null,
    setSetting: async () => undefined
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => value,
    openText: () => null
}));
vi.mock("node:os", async (original) => ({
    ...(await original<typeof import("node:os")>()),
    networkInterfaces: () => ({
        eth0: [{ family: "IPv4", internal: false, cidr: "172.18.0.5/16" }]
    })
}));
vi.mock("@/lib/host-address", () => ({
    getHostLanIp: async () => "192.168.88.10",
    getHostLanIps: async () => ["192.168.88.10"]
}));

const { POST } = await import("@/app/api/router/unifi/inform/route");
const native = await import("@/lib/router/equipment/inform/service");

function post(source: string | null, body: Uint8Array = new Uint8Array(0)): Promise<Response> {
    return POST(
        new Request("http://web:3000/api/router/unifi/inform", {
            method: "POST",
            body,
            headers: source ? { "x-real-ip": source, "x-forwarded-for": source } : {}
        })
    );
}

beforeEach(() => native.resetMemory());

describe("inform endpoint", () => {
    it("answers a LAN source with its marker, so the screen's check can find it", async () => {
        const answer = await post("192.168.88.20");
        expect(answer.status).toBe(400);
        expect(answer.headers.get(native.INFORM_MARKER)).toBe("1");
    });

    it("refuses a public, missing or IPv6 source, still marked for the self-check", async () => {
        for (const source of [
            "8.8.8.8",
            null,
            "not-an-address",
            "fd00::1",
            "127.0.0.1",
            "172.18.0.1"
        ]) {
            const answer = await post(source);
            expect(answer.status).toBe(404);
            expect(answer.headers.get(native.INFORM_MARKER)).toBe("1");
        }
    });

    it("refuses an oversized body before reading it all", async () => {
        const answer = await post("192.168.88.20", new Uint8Array(600 * 1024));
        expect(answer.status).toBe(413);
    });
});

describe("inform endpoint against other containers", () => {
    it("refuses an app container on the edge's network and the relay", async () => {
        // polaris-proxy is not one of the dashboard's own networks, so it is not in ownSubnets.
        for (const source of ["172.20.0.3", "10.213.254.5", "192.168.89.20"]) {
            const answer = await post(source);
            expect(answer.status).toBe(404);
        }
    });

    it("refuses a forwarding chain the edge did not write", async () => {
        const answer = await POST(
            new Request("http://web:3000/api/router/unifi/inform", {
                method: "POST",
                body: new Uint8Array(0),
                headers: {
                    "x-real-ip": "192.168.88.20",
                    "x-forwarded-for": "192.168.88.20, 172.20.0.3"
                }
            })
        );
        expect(answer.status).toBe(404);
    });
});
