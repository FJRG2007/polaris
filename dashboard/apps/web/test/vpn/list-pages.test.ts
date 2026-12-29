/**
 * The VPN's tables are read a page at a time and narrowed in the database: every
 * search and cut becomes a condition on the query, the page is bounded, and the
 * next one starts after the last row by its keyset - never a whole table read
 * and filtered here.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    user: { findMany: vi.fn(async () => []) },
    appSuspension: { findMany: async () => [] },
    userPermission: { findMany: vi.fn(async () => []) },
    userRole: { findMany: vi.fn(async () => []) },
    policy: { findMany: vi.fn(async () => []) },
    vpnAccess: { findMany: vi.fn() },
    vpnNode: { findMany: vi.fn() },
    vpnPeer: { findMany: vi.fn() }
}));

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/auth", () => ({ resolveGlobalStatements: async () => [] }));
vi.mock("@/lib/vpn/own-addresses", () => ({
    polarisAddresses: async () => ({ hosts: [], addresses: [] })
}));
vi.mock("@/lib/vpn/access-carry", () => ({ ensureVpnAccessCarried: async () => {} }));
vi.mock("@/lib/setting-store", () => ({ getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock("@/lib/deploy/server-edge", () => ({ edgeLauncher: () => "sh" }));
vi.mock("@/lib/app-edge", () => ({ edgeHostnameTaken: vi.fn() }));
vi.mock("@/lib/ip-location", () => ({ locate: async () => ({ countryCode: null, city: null, source: null }) }));
vi.mock("@/lib/domain-service", () => ({ deployBase: async () => "sslip.io" }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({ decryptSecret: vi.fn(), encryptSecret: vi.fn() }));
vi.mock("@/lib/host-service", () => ({ getHostConnectionUnscoped: vi.fn() }));
vi.mock("@polaris/ssh", () => ({ openSshClient: vi.fn(), execCommand: vi.fn() }));

import * as service from "@/lib/vpn/wireguard-service";
import { encodeCursor } from "@/lib/pagination/cursor";

const AT = new Date("2029-01-02T03:04:05.000Z");
const ID = "0190f1c2-0000-7000-8000-000000000001";

function peer(index: number) {
    return {
        id: `0190f1c2-0000-7000-8000-${String(index).padStart(12, "0")}`,
        name: `fixture-device-${index}`,
        lastHandshake: null,
        received: 1n,
        sent: 2n,
        createdAt: AT,
        node: { name: "Fixture node", exit: "direct" },
        user: { id: "fixture-user", name: "Fixture Person", email: "fixture@example.test" }
    };
}

/** The `where` the last findMany on `table` was asked with. */
function lastWhere(table: { findMany: ReturnType<typeof vi.fn> }): unknown {
    return (table.findMany.mock.calls.at(-1)?.[0] as { where: unknown }).where;
}

beforeEach(() => {
    db.vpnPeer.findMany.mockReset();
    db.vpnNode.findMany.mockReset();
    db.vpnAccess.findMany.mockReset();
});

describe("devicesPage", () => {
    it("reads one row past the page to know there is a next one, and says where it starts", async () => {
        db.vpnPeer.findMany.mockResolvedValue([peer(1), peer(2), peer(3)]);
        const page = await service.devicesPage(
            { id: "fixture-user", isAdmin: true },
            { query: "", filter: "all" },
            null,
            2
        );
        expect(page.items.map((item) => item.name)).toEqual([
            "fixture-device-1",
            "fixture-device-2"
        ]);
        expect(page.items[0]).toMatchObject({ received: "1", sent: "2" });
        expect(page.items[0]).not.toHaveProperty("createdAt");
        expect(page.next).toBe(encodeCursor({ at: AT, id: peer(2).id }));
        const asked = db.vpnPeer.findMany.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(asked.take).toBe(3);
        expect(asked.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
        expect(asked.where).toEqual({});
    });

    it("keeps somebody to their own devices, and narrows by search, cut and cursor in the query", async () => {
        db.vpnPeer.findMany.mockResolvedValue([]);
        await service.devicesPage(
            { id: "fixture-user", isAdmin: false },
            { query: "lap", filter: "online" },
            encodeCursor({ at: AT, id: ID }),
            10
        );
        const where = lastWhere(db.vpnPeer) as { AND: Record<string, unknown>[] };
        expect(where.AND[0]).toEqual({ userId: "fixture-user" });
        expect(where.AND[1]).toHaveProperty("lastHandshake.gte");
        // Somebody's own list searches their devices and servers, never other people.
        expect(JSON.stringify(where.AND[2])).not.toContain("email");
        expect(where.AND[3]).toEqual({
            OR: [{ createdAt: { lt: AT } }, { createdAt: AT, id: { lt: ID } }]
        });
    });

    it("searches the owner too for an administrator", async () => {
        db.vpnPeer.findMany.mockResolvedValue([]);
        await service.devicesPage(
            { id: "fixture-admin", isAdmin: true },
            { query: "fixture", filter: "offline" },
            null
        );
        const where = lastWhere(db.vpnPeer) as { AND: Record<string, unknown>[] };
        expect(where.AND[0]).toHaveProperty("OR");
        expect(JSON.stringify(where.AND[1])).toContain("email");
    });
});

describe("listNodesPage", () => {
    it("cuts by exit and pages oldest first", async () => {
        db.vpnNode.findMany.mockResolvedValue([]);
        await service.listNodesPage({ query: "", filter: "tor" }, encodeCursor({ at: AT, id: ID }));
        const asked = db.vpnNode.findMany.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(asked.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
        expect(asked.where).toEqual({
            AND: [
                { exit: "tor" },
                { OR: [{ createdAt: { gt: AT } }, { createdAt: AT, id: { gt: ID } }] }
            ]
        });
    });
});

describe("listAccessPage", () => {
    it("cuts by suspended, searches the person, and keys the page on the person", async () => {
        db.vpnAccess.findMany.mockResolvedValue([
            {
                userId: ID,
                nodes: [],
                deviceLimit: 5,
                dataLimitGb: null,
                expiresAt: null,
                suspended: true,
                usedBytes: 7n,
                createdAt: AT,
                user: { name: "Fixture Person", email: "fixture@example.test", isAdmin: true }
            }
        ]);
        const page = await service.listAccessPage({ query: "fix", filter: "suspended" }, null);
        expect(page.items[0]).toMatchObject({ usedBytes: "7", holdsVpn: true });
        expect(page.next).toBeNull();
        const asked = db.vpnAccess.findMany.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(asked.orderBy).toEqual([{ createdAt: "desc" }, { userId: "desc" }]);
        const where = asked.where as { AND: Record<string, unknown>[] };
        expect(where.AND[0]).toEqual({ suspended: true });
        expect(JSON.stringify(where.AND[1])).toContain("email");
    });
});
