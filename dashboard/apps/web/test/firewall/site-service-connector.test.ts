/**
 * Reading a tunnel site's connector and creating the site with its tunnel: the status
 * comes from the tunnel's public end, the first time it is seen connected is recorded
 * (that is what publishes the route), a tunnel that cannot be opened takes the row with
 * it, and an origin that is Polaris's own is refused before anything is made.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const update = vi.fn();
const create = vi.fn();
const deleteMany = vi.fn();
const findUnique = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        protectedSite: { update, create, deleteMany, findUnique },
        $transaction: vi.fn()
    }
}));
vi.mock("@/lib/safe-fetch", () => ({ reachable: vi.fn() }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/app-edge", () => ({ edgeHostnameTaken: vi.fn(async () => false) }));
const syncAppRoutes = vi.fn(async () => undefined);
vi.mock("@/lib/deploy-service", () => ({ syncAppRoutes }));
vi.mock("@/lib/firewall/site-probes", () => ({
    probeCertificate: vi.fn(),
    probeDns: vi.fn(),
    probeOrigin: vi.fn(),
    probeTunnelOrigin: vi.fn(),
    ownAddresses: vi.fn(async () => ["198.51.100.7"])
}));
const openShare = vi.fn();
const readShareStatuses = vi.fn();
vi.mock("@/lib/deploy/wireguard/share-service", () => ({
    openShare,
    readShareStatuses,
    siteConnectorKeys: vi.fn(),
    stopShare: vi.fn()
}));

const service = await import("@/lib/firewall/site-service");

const SHARE = "0190bbbb-cccc-7ddd-8eee-ffff00000009";
const NOW = new Date("2026-12-21T10:00:00Z");

function row(over: Record<string, unknown> = {}) {
    return {
        id: "0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001",
        ownerId: "0190aaaa-bbbb-7ccc-8ddd-000000000001",
        hostname: "www.example.com",
        originUrl: "http://localhost:3000",
        mode: "tunnel",
        tlsMode: "flexible",
        minTls: "1.2",
        enabled: true,
        edgeConfig: null,
        dnsOkAt: null,
        dnsDetail: null,
        certOkAt: null,
        certDetail: null,
        originOkAt: null,
        originDetail: null,
        liveAt: null,
        shareId: SHARE,
        connectorOkAt: null,
        ...over
    } as never;
}

const seconds = Math.floor(Date.now() / 1000);

beforeEach(() => {
    vi.clearAllMocks();
    update.mockImplementation(async ({ data }: { data: object }) => row(data));
});

describe("checkConnector", () => {
    it("records the first time the connector is seen and publishes the route", async () => {
        readShareStatuses.mockResolvedValue({
            [SHARE]: { health: "up", lastHandshake: seconds - 5, rxBytes: 1, txBytes: 2 }
        });
        const { site, status } = await service.checkConnector("u", row());
        expect(status.state).toBe("connected");
        expect(update).toHaveBeenCalledWith(
            expect.objectContaining({ data: { connectorOkAt: expect.any(Date) } })
        );
        expect(site.connectorOkAt).toBeInstanceOf(Date);
        expect(syncAppRoutes).toHaveBeenCalledTimes(1);
    });

    it("writes nothing once it was seen, and nothing while it is not connected", async () => {
        readShareStatuses.mockResolvedValue({
            [SHARE]: { health: "up", lastHandshake: seconds - 5, rxBytes: 0, txBytes: 0 }
        });
        await service.checkConnector("u", row({ connectorOkAt: NOW }));
        readShareStatuses.mockResolvedValue({
            [SHARE]: { health: "waiting", lastHandshake: 0, rxBytes: 0, txBytes: 0 }
        });
        const waiting = await service.checkConnector("u", row());
        expect(waiting.status.state).toBe("waiting");
        readShareStatuses.mockResolvedValue({
            [SHARE]: { health: "down", lastHandshake: seconds - 3600, rxBytes: 0, txBytes: 0 }
        });
        expect((await service.checkConnector("u", row({ connectorOkAt: NOW }))).status.state).toBe("offline");
        expect(update).not.toHaveBeenCalled();
        expect(syncAppRoutes).not.toHaveBeenCalled();
    });

    it("says nothing about a connector whose public end cannot be read", async () => {
        readShareStatuses.mockRejectedValue(new Error("unreachable"));
        expect((await service.checkConnector("u", row())).status.state).toBe("unknown");
        readShareStatuses.mockResolvedValue({
            [SHARE]: { health: "unknown", lastHandshake: 0, rxBytes: 0, txBytes: 0 }
        });
        expect((await service.checkConnector("u", row())).status.state).toBe("unknown");
        expect(update).not.toHaveBeenCalled();
    });

    it("has no connector on a record-mode site", async () => {
        await expect(service.checkConnector("u", row({ mode: "dns", shareId: null }))).rejects.toMatchObject({
            code: "order"
        });
    });
});

describe("createSite in tunnel mode", () => {
    const input = { hostname: "www.example.com", origin: "http://localhost:3000", mode: "tunnel" as const };

    beforeEach(() => {
        findUnique.mockResolvedValue(null);
        create.mockResolvedValue(row({ shareId: null }));
    });

    it("opens a tunnel for the site and keeps its share on the row", async () => {
        openShare.mockResolvedValue({ id: SHARE });
        const site = await service.createSite("u", input);
        expect(openShare).toHaveBeenCalledWith(
            "u",
            expect.objectContaining({ protocol: "http", keep: true, port: 3000, siteId: expect.any(String) })
        );
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { shareId: SHARE } }));
        expect(site.shareId).toBe(SHARE);
    });

    it("takes the row with it when the tunnel cannot be opened", async () => {
        openShare.mockRejectedValue(new Error("no server"));
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(service.createSite("u", input)).rejects.toMatchObject({ code: "tunnel" });
        expect(deleteMany).toHaveBeenCalled();
    });

    it("refuses an origin that is Polaris's own before anything is made", async () => {
        await expect(
            service.createSite("u", { ...input, origin: "http://198.51.100.7:3000" })
        ).rejects.toMatchObject({ code: "own" });
        await expect(service.createSite("u", { ...input, origin: "http://postgres:5432" })).rejects.toMatchObject({
            code: "own"
        });
        expect(create).not.toHaveBeenCalled();
        expect(openShare).not.toHaveBeenCalled();
    });

    it("takes a private origin, which only the connector reaches", async () => {
        openShare.mockResolvedValue({ id: SHARE });
        await expect(service.createSite("u", { ...input, origin: "http://10.0.0.5:8080" })).resolves.toBeDefined();
    });
});
