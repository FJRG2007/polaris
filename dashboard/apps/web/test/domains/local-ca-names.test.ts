/**
 * The names on the local certificate.
 *
 * The leaf is re-issued whenever this list changes, and every re-issue invalidates
 * the trust a browser had already granted - which shows up first as a terminal that
 * will not connect, because a WebSocket refuses an untrusted certificate outright.
 * So the list must not move on its own: no docker-internal address (a new one on
 * every container recreate) and no dependence on the order rows came back in.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn(async () => [
    { hostname: "app.plr.local" },
    { hostname: "a.10-0-1-8.sslip.io" }
]);
const access = vi.fn(async () => undefined);
const hostLanIps = vi.fn(async () => ["10.0.1.42"] as string[]);
const interfaces = vi.fn(() => ({
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    eth0: [{ family: "IPv4", internal: false, address: "172.18.0.8" }]
}));

vi.mock("@polaris/db", () => ({ prisma: { domain: { findMany } } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: "/var/lib/polaris" }) }));
vi.mock("@/lib/host-address", () => ({ getHostLanIps: hostLanIps }));
vi.mock("@/lib/router/equipment/leg-service", () => ({
    edgeLegAddresses: async () => ["10.99.30.2"]
}));
vi.mock("node:os", () => ({ networkInterfaces: interfaces }));
vi.mock("node:fs/promises", () => ({
    access,
    mkdir: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn()
}));

const { subjectAltNames } = await import("../../src/lib/local-ca-service");

describe("the local certificate's names", () => {
    beforeEach(() => {
        process.env.POLARIS_PUBLIC_IP = "10.0.1.138";
        delete process.env.POLARIS_PUBLIC_DOMAIN;
        access.mockResolvedValue(undefined);
    });

    it("covers the LAN names and the addresses a browser reaches", async () => {
        const names = await subjectAltNames();
        expect(names).toContain("DNS:polaris.local");
        expect(names).toContain("DNS:*.plr.local");
        expect(names).toContain("DNS:app.plr.local");
        expect(names).toContain("IP:10.0.1.42");
        expect(names).toContain("IP:127.0.0.1");
    });

    it("names its addresses on the networks whose devices reach it", async () => {
        expect(await subjectAltNames()).toContain("IP:10.99.30.2");
    });

    it("names every address the machine holds now, not the one written at install", async () => {
        hostLanIps.mockResolvedValueOnce(["192.168.50.7", "192.168.50.9"]);
        const names = await subjectAltNames();
        expect(names).toContain("IP:192.168.50.7");
        expect(names).toContain("IP:192.168.50.9");
        expect(names).not.toContain("IP:10.0.1.138");
    });

    it("falls back to the install-time address when none is known", async () => {
        hostLanIps.mockResolvedValueOnce([]);
        expect(await subjectAltNames()).toContain("IP:10.0.1.138");
    });

    it("leaves out the container's own docker address", async () => {
        expect(await subjectAltNames()).not.toContain("IP:172.18.0.8");
    });

    it("uses the machine's own interfaces when Polaris runs on it directly", async () => {
        // No /.dockerenv: the interfaces are the ones clients actually connect to.
        access.mockRejectedValue(new Error("ENOENT"));
        interfaces.mockReturnValueOnce({
            lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
            enp3s0: [{ family: "IPv4", internal: false, address: "10.0.1.7" }]
        });
        expect(await subjectAltNames()).toContain("IP:10.0.1.7");
    });

    it("does not change when the same domains come back in another order", async () => {
        const first = await subjectAltNames();
        findMany.mockResolvedValueOnce([
            { hostname: "a.10-0-1-8.sslip.io" },
            { hostname: "app.plr.local" }
        ]);
        expect(await subjectAltNames()).toEqual(first);
    });

    it("survives a database that is not up yet", async () => {
        findMany.mockRejectedValueOnce(new Error("connection refused"));
        expect(await subjectAltNames()).toContain("DNS:polaris.local");
    });
});
