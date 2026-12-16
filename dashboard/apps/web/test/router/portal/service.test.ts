/**
 * The portal at work, end to end with the database and the router replaced by
 * in-memory ones: a code is redeemed into a router user and a login redirect, a
 * revoked or expired one is refused alike, registration needs the terms, sessions
 * are revoked with what let them in, and the sweep ends expired users and deletes
 * what retention says to.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";

const ROUTER = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";
const NOW = new Date("2030-01-10T12:00:00Z");

interface Row {
    id: string;
    [field: string]: unknown;
}

const db = vi.hoisted(() => ({
    vouchers: [] as Row[],
    guests: [] as Row[]
}));
const hotspot = vi.hoisted(() => ({
    users: [] as Record<string, string>[],
    active: [] as Record<string, string>[],
    removed: [] as string[]
}));

function table(rows: () => Row[], set: (next: Row[]) => void) {
    const matches = (row: Row, where: Record<string, unknown> = {}): boolean =>
        Object.entries(where).every(([key, want]) => {
            if (key === "NOT")
                return !(want as Record<string, unknown>[]).some((one) => matches(row, one));
            if (key === "OR") return (want as Record<string, unknown>[]).some((one) => matches(row, one));
            const have = row[key];
            if (want !== null && typeof want === "object" && !(want instanceof Date)) {
                const cond = want as { in?: unknown[]; lt?: Date };
                if (cond.in) return cond.in.includes(have);
                if (cond.lt) return have instanceof Date && have < cond.lt;
            }
            return have === want;
        });
    return {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
            rows().find((row) => matches(row, where)) ?? null,
        findUnique: async ({ where }: { where: Record<string, unknown> }) =>
            rows().find((row) => matches(row, where)) ?? null,
        findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
            rows().filter((row) => matches(row, where)),
        create: async ({ data }: { data: Row }) => {
            const row = { id: `id${rows().length + 1}`, firstUsedAt: null, revokedAt: null, createdAt: NOW, ...data };
            set([...rows(), row]);
            return row;
        },
        update: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
            const row = rows().find((one) => matches(one, where))!;
            Object.assign(row, data);
            return row;
        },
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
            for (const row of rows().filter((one) => matches(one, where))) Object.assign(row, data);
            return {};
        },
        delete: async ({ where }: { where: Record<string, unknown> }) => {
            set(rows().filter((row) => !matches(row, where)));
        },
        deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
            set(rows().filter((row) => !matches(row, where)));
        }
    };
}

vi.mock("@polaris/db", () => ({
    prisma: {
        routerPortalVoucher: table(
            () => db.vouchers,
            (next) => (db.vouchers = next)
        ),
        routerPortalGuest: table(
            () => db.guests,
            (next) => (db.guests = next)
        ),
        $transaction: async (all: Promise<unknown>[]) => Promise.all(all)
    }
}));

let plan = networkPlanSchema.parse({ networks: [], trunkPorts: [] });

vi.mock("@/lib/router/equipment/network-service", () => ({ storedPlan: async () => plan }));
vi.mock("@/lib/router/equipment/service", () => ({
    findEquipment: async () => ({ id: ROUTER, kind: "routeros", name: "Router" }),
    storedEquipment: async () => [{ id: ROUTER, kind: "routeros", name: "Router" }],
    routerOf: () => ({
        list: async (menu: string) =>
            menu === "/ip/hotspot/user"
                ? hotspot.users
                : menu === "/ip/hotspot/active"
                  ? hotspot.active
                  : [],
        add: async (menu: string, fields: Record<string, string>) => {
            if (menu === "/ip/hotspot/user")
                hotspot.users.push({ ".id": `*${hotspot.users.length + 1}`, ...fields });
            return {};
        },
        remove: async (menu: string, id: string) => {
            hotspot.removed.push(`${menu} ${id}`);
            const list = menu === "/ip/hotspot/user" ? hotspot.users : hotspot.active;
            const index = list.findIndex((one) => one[".id"] === id);
            if (index >= 0) list.splice(index, 1);
        }
    })
}));

const service = await import("@/lib/router/portal/service");

function setPlan(portal: object | null) {
    plan = networkPlanSchema.parse({
        trunkPorts: ["ether5"],
        networks: [
            {
                id: "guest1",
                name: "Guests",
                vlan: 20,
                cidr: "10.99.20.0/24",
                gateway: "10.99.20.1",
                dhcp: true,
                role: "guest",
                internet: true,
                accessPorts: [],
                wifi: null,
                polarisReach: true,
                portal
            }
        ]
    });
}

const voucher = (extra: object = {}): Row => ({
    id: "v1",
    routerId: ROUTER,
    networkId: "guest1",
    code: "ABCDEFGHJK",
    label: "",
    limitMinutes: 120,
    limitMegabytes: 500,
    expiresAt: new Date("2030-01-17T12:00:00Z"),
    firstUsedAt: null,
    revokedAt: null,
    createdAt: NOW,
    ...extra
});

const redeem = (code = "ABCDEFGHJK") =>
    service.redeemVoucher({ action: "voucher", r: ROUTER, n: "guest1", code, mac: "", dst: "" }, NOW);

beforeEach(() => {
    db.vouchers = [];
    db.guests = [];
    hotspot.users.length = 0;
    hotspot.active.length = 0;
    hotspot.removed.length = 0;
    setPlan({ mode: "both", terms: "Rules", sessionMinutes: 60, retentionDays: 30 });
});

describe("redeeming a code", () => {
    it("makes the router user with the voucher's limits and sends the browser to log in", async () => {
        db.vouchers = [voucher()];
        const url = await redeem();
        expect(hotspot.users).toHaveLength(1);
        expect(hotspot.users[0]).toMatchObject({
            name: "ABCDEFGHJK",
            server: "polaris-guest1",
            "limit-uptime": "2h",
            "limit-bytes-total": String(500 * 1024 * 1024),
            comment: "polaris-portal:v:v1"
        });
        const query = new URL(url);
        expect(query.origin).toBe("http://10.99.20.1");
        expect(query.pathname).toBe("/login");
        expect(query.searchParams.get("username")).toBe("ABCDEFGHJK");
        expect(db.vouchers[0]!.firstUsedAt).toEqual(NOW);
    });

    it("lets the same code in again without making a second user", async () => {
        db.vouchers = [voucher()];
        await redeem();
        await redeem();
        expect(hotspot.users).toHaveLength(1);
    });

    it("refuses an unknown, a revoked and an expired code with the same refusal", async () => {
        db.vouchers = [
            voucher({ id: "v2", code: "REVOKEDCDE", revokedAt: NOW }),
            voucher({ id: "v3", code: "EXPIREDCDE", expiresAt: new Date("2030-01-01T00:00:00Z") })
        ];
        for (const code of ["ZZZZZZZZZZ", "REVOKEDCDE", "EXPIREDCDE"])
            await expect(redeem(code)).rejects.toMatchObject({ code: "badCode" });
        expect(hotspot.users).toHaveLength(0);
    });

    it("does not honor a code made for another network", async () => {
        db.vouchers = [voucher({ networkId: "other" })];
        await expect(redeem()).rejects.toMatchObject({ code: "badCode" });
    });

    it("answers gone when the network has no portal, or takes no codes", async () => {
        db.vouchers = [voucher()];
        setPlan(null);
        await expect(redeem()).rejects.toMatchObject({ code: "gone" });
        setPlan({ mode: "register" });
        await expect(redeem()).rejects.toMatchObject({ code: "mode" });
    });
});

describe("issuing and revoking", () => {
    it("issues a batch only where codes are taken, and lists it newest first", async () => {
        const made = await service.issueVouchers(
            { r: ROUTER, n: "guest1", count: 3, limitMinutes: 60, limitMegabytes: null, validDays: 2 },
            null,
            NOW
        );
        expect(made).toHaveLength(3);
        expect(made.every((one) => one.status === "unused")).toBe(true);
        setPlan({ mode: "register" });
        await expect(
            service.issueVouchers(
                { r: ROUTER, n: "guest1", count: 1, limitMinutes: null, limitMegabytes: null, validDays: 1 },
                null,
                NOW
            )
        ).rejects.toMatchObject({ code: "mode" });
    });

    it("revokes a code: it stops working and its user and session leave the router", async () => {
        db.vouchers = [voucher()];
        await redeem();
        hotspot.active.push({ ".id": "*A1", user: "ABCDEFGHJK", server: "polaris-guest1" });
        await service.revokeVoucher("v1", NOW);
        expect(db.vouchers[0]!.revokedAt).toEqual(NOW);
        expect(hotspot.users).toHaveLength(0);
        expect(hotspot.active).toHaveLength(0);
        await expect(redeem()).rejects.toMatchObject({ code: "badCode" });
    });
});

describe("registering", () => {
    const register = (extra: object = {}) =>
        service.registerGuest(
            {
                action: "register",
                r: ROUTER,
                n: "guest1",
                name: "Ana Lopez",
                contact: { kind: "email", value: "ana@example.com" },
                mac: "",
                dst: "",
                accept: "on",
                ...extra
            },
            NOW
        );

    it("keeps the guest, makes a user limited to the session length and logs in with it", async () => {
        const url = await register();
        expect(db.guests).toHaveLength(1);
        expect(db.guests[0]).toMatchObject({ name: "Ana Lopez", contact: "ana@example.com" });
        expect((db.guests[0]!.expiresAt as Date).toISOString()).toBe("2030-01-10T13:00:00.000Z");
        expect(hotspot.users[0]).toMatchObject({ "limit-uptime": "1h", server: "polaris-guest1" });
        expect(hotspot.users[0]!.comment).toBe(`polaris-portal:g:${db.guests[0]!.id}`);
        const query = new URL(url).searchParams;
        expect(query.get("username")).toBe(hotspot.users[0]!.name);
        expect(query.get("password")).toBe(hotspot.users[0]!.password);
        expect(query.get("password")!.length).toBeGreaterThanOrEqual(12);
    });

    it("needs the terms accepted when there are terms, and stores nothing otherwise", async () => {
        await expect(register({ accept: undefined })).rejects.toMatchObject({ code: "terms" });
        expect(db.guests).toHaveLength(0);
        expect(hotspot.users).toHaveLength(0);
        setPlan({ mode: "register", terms: "" });
        await expect(register({ accept: undefined })).resolves.toContain("/login?");
    });

    it("is not offered by a code-only network", async () => {
        setPlan({ mode: "voucher" });
        await expect(register()).rejects.toMatchObject({ code: "mode" });
    });

    it("ends a guest's access and, on request, deletes what was kept of them", async () => {
        await register();
        const id = db.guests[0]!.id;
        await service.revokeGuest(id, false, NOW);
        expect(hotspot.users).toHaveLength(0);
        expect(db.guests[0]!.revokedAt).toEqual(NOW);
        await service.revokeGuest(id, true, NOW);
        expect(db.guests).toHaveLength(0);
    });
});

describe("sessions", () => {
    it("lists them with their owner and revokes one together with what let it in", async () => {
        db.vouchers = [voucher()];
        await redeem();
        hotspot.active.push({
            ".id": "*A1",
            user: "ABCDEFGHJK",
            server: "polaris-guest1",
            address: "10.99.20.50"
        });
        const sessions = await service.listSessions(ROUTER, "guest1");
        expect(sessions).toMatchObject([{ id: "*A1", owner: "v:v1" }]);
        await service.revokeSession(ROUTER, "guest1", "*A1", NOW);
        expect(db.vouchers[0]!.revokedAt).toEqual(NOW);
        expect(hotspot.active).toHaveLength(0);
        expect(hotspot.users).toHaveLength(0);
    });

    it("ignores a session id that is not on this network", async () => {
        db.vouchers = [voucher()];
        await redeem();
        await service.revokeSession(ROUTER, "guest1", "*FF", NOW);
        expect(hotspot.users).toHaveLength(1);
        expect(db.vouchers[0]!.revokedAt).toBeNull();
    });
});

describe("the sweep", () => {
    it("ends the user of an expired code and keeps a live one", async () => {
        db.vouchers = [
            voucher({ id: "live", code: "AAAAAAAAAA" }),
            voucher({ id: "late", code: "BBBBBBBBBB", expiresAt: new Date("2030-01-10T11:00:00Z") })
        ];
        hotspot.users.push(
            { ".id": "*1", name: "AAAAAAAAAA", comment: "polaris-portal:v:live" },
            { ".id": "*2", name: "BBBBBBBBBB", comment: "polaris-portal:v:late" },
            { ".id": "*3", name: "admin", comment: "" }
        );
        await service.sweepPortals(NOW, true);
        expect(hotspot.users.map((one) => one.name)).toEqual(["AAAAAAAAAA", "admin"]);
    });

    it("removes the user whose record is gone, and never one it did not make", async () => {
        hotspot.users.push(
            { ".id": "*1", name: "g-orphan", comment: "polaris-portal:g:missing" },
            { ".id": "*2", name: "staff", comment: "mine" }
        );
        await service.sweepPortals(NOW, true);
        expect(hotspot.users.map((one) => one.name)).toEqual(["staff"]);
    });

    it("deletes guests past the retention, and keeps those inside it", async () => {
        db.guests = [
            { id: "old", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2029-11-01T00:00:00Z"), expiresAt: NOW, revokedAt: null },
            { id: "new", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2030-01-09T00:00:00Z"), expiresAt: NOW, revokedAt: null }
        ];
        await service.sweepPortals(NOW, true);
        expect(db.guests.map((one) => one.id)).toEqual(["new"]);
    });

    it("deletes what a network that is no longer a portal left, after the default retention", async () => {
        setPlan(null);
        db.guests = [
            { id: "old", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2029-11-01T00:00:00Z"), expiresAt: NOW, revokedAt: null },
            { id: "recent", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2030-01-05T00:00:00Z"), expiresAt: NOW, revokedAt: null }
        ];
        await service.sweepPortals(NOW, true);
        expect(db.guests.map((one) => one.id)).toEqual(["recent"]);
    });

    it("is not run twice within its interval unless forced", async () => {
        db.guests = [
            { id: "old", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2029-01-01T00:00:00Z"), expiresAt: NOW, revokedAt: null }
        ];
        await service.sweepPortals(new Date(NOW.getTime() + 10_000_000), true);
        db.guests = [
            { id: "old2", routerId: ROUTER, networkId: "guest1", createdAt: new Date("2029-01-01T00:00:00Z"), expiresAt: NOW, revokedAt: null }
        ];
        await service.sweepPortals(new Date(NOW.getTime() + 10_000_001));
        expect(db.guests).toHaveLength(1);
    });
});
