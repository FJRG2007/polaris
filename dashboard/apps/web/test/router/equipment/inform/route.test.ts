/** The inform endpoint as the edge calls it: LAN sources only, its marker on every answer. */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/setting-store", () => ({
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
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.168.88.10" }));

const { POST } = await import("@/app/api/router/unifi/inform/route");
const native = await import("@/lib/router/equipment/inform/service");

function post(source: string | null, body: Uint8Array = new Uint8Array(0)): Promise<Response> {
    return POST(
        new Request("http://web:3000/api/router/unifi/inform", {
            method: "POST",
            body,
            headers: source ? { "x-real-ip": source } : {}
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
