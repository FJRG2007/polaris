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
    guests: [] as Row[],
    users: [] as Row[],
    invites: [] as Row[],
    audited: [] as string[]
}));
const hotspot = vi.hoisted(() => ({
    users: [] as Record<string, string>[],
    active: [] as Record<string, string>[],
    profiles: [] as Record<string, string>[],
    hosts: [] as Record<string, string>[],
    garden: [] as Record<string, string>[],
    signInHost: "polaris.example.com" as string | null,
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
                const cond = want as { in?: unknown[]; lt?: Date; not?: unknown };
                if ("not" in cond) return have !== cond.not;
                if (cond.in) return cond.in.includes(have);
                if (cond.lt) return have instanceof Date && have < cond.lt;
            }
            return have === want;
        });
    return {
        findFirst: async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: object }) => {
            const found = rows().filter((row) => matches(row, where));
            // The only order asked of it is newest first.
            if (orderBy) found.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
            return found[0] ?? null;
        },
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
            // Like Postgres: an id column refuses a value that is not an id at all.
            const id = where.id as { not?: unknown } | string | undefined;
            if (id === "" || (typeof id === "object" && id?.not === ""))
                throw new Error("Inconsistent column data: Error creating UUID");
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

/** The accounts told they joined a network. */
const announced: string[] = [];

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
        routerPortalInvite: {
            findUnique: async ({ where }: { where: { routerId_networkId_userId: { userId: string } } }) =>
                db.invites.find((one) => one.userId === where.routerId_networkId_userId.userId) ?? null,
            deleteMany: async () => ({})
        },
        user: {
            findMany: async ({ where }: { where: { id: { in: string[] }; bannedAt: null } }) =>
                db.users.filter((one) => where.id.in.includes(one.id) && one.bannedAt === null)
        },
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
                  : menu === "/ip/hotspot/user/profile"
                    ? hotspot.profiles
                    : menu === "/ip/hotspot/host"
                    ? hotspot.hosts
                    : menu === "/ip/hotspot/walled-garden/ip"
                      ? hotspot.garden
                      : [],
        set: async (_menu: string, id: string, fields: Record<string, string>) => {
            Object.assign(hotspot.users.find((one) => one[".id"] === id)!, fields);
        },
        add: async (menu: string, fields: Record<string, string>) => {
            if (menu === "/ip/hotspot/walled-garden/ip")
                hotspot.garden.push({ ".id": `*G${hotspot.garden.length}`, ...fields });
            if (menu === "/ip/hotspot/user/profile") hotspot.profiles.push({ ...fields });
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

vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (entry: { action: string }) => void db.audited.push(entry.action)
}));

vi.mock("@/lib/router/portal/sign-in-host", () => ({
    signInHost: async () => hotspot.signInHost
}));

const service = await import("@/lib/router/portal/service");
const { bulkVouchers } = await import("@/lib/router/portal/voucher-admin");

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
    devices: 1,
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
    db.users = [];
    db.invites = [];
    db.audited = [];
    hotspot.users.length = 0;
    hotspot.active.length = 0;
    hotspot.removed.length = 0;
    hotspot.hosts.length = 0;
    hotspot.profiles.length = 0;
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

describe("devices per code", () => {
    it("leaves a one-device code on the router's default profile", async () => {
        db.vouchers = [voucher()];
        await redeem();
        expect(hotspot.users[0]).not.toHaveProperty("profile");
        expect(hotspot.profiles).toHaveLength(0);
    });

    it("gives a shared code a profile that allows that many, made once", async () => {
        db.vouchers = [voucher({ devices: 3 }), voucher({ id: "v2", code: "BCDEFGHJKL", devices: 3 })];
        await redeem();
        await redeem();
        await redeem("BCDEFGHJKL");
        expect(hotspot.profiles).toEqual([{ name: "polaris-d3", "shared-users": "3" }]);
        expect(hotspot.users.map((one) => one.profile)).toEqual(["polaris-d3", "polaris-d3"]);
    });

    it.each(["anyone", "accounts"])("issues and takes codes with access %s", async (access) => {
        for (const mode of ["voucher", "both"]) {
            db.vouchers = [];
            hotspot.users.length = 0;
            setPlan({ mode, access, terms: "" });
            const [made] = await service.issueVouchers(
                {
                    r: ROUTER,
                    n: "guest1",
                    count: 1,
                    limitMinutes: 60,
                    limitMegabytes: null,
                    devices: 2,
                    validDays: 1
                },
                null,
                NOW
            );
            expect(made!.devices).toBe(2);
            await expect(redeem(made!.code)).resolves.toContain("/login?");
        }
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
        const id = "00000000-0000-4000-8000-000000000001";
        db.vouchers = [voucher({ id })];
        await redeem();
        hotspot.active.push({ ".id": "*A1", user: "ABCDEFGHJK", server: "polaris-guest1" });
        await bulkVouchers({ r: ROUTER, n: "guest1", op: "revoke", ids: [id] }, NOW);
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
describe("registering with no end", () => {
    const register = () =>
        service.registerGuest(
            {
                action: "register",
                r: ROUTER,
                n: "guest1",
                name: "Ana Lopez",
                contact: { kind: "email", value: "ana@example.com" },
                mac: "",
                dst: "",
                accept: "on"
            },
            NOW
        );

    it("makes a user with no uptime limit and a record with no end", async () => {
        setPlan({ mode: "register", terms: "", sessionMinutes: null });
        await register();
        expect(hotspot.users[0]).not.toHaveProperty("limit-uptime");
        expect(db.guests[0]!.expiresAt).toBeNull();
    });

    it("keeps the user online past any date and past the retention, until it is revoked", async () => {
        setPlan({ mode: "register", terms: "", sessionMinutes: null, retentionDays: 1 });
        await register();
        const later = new Date(NOW.getTime() + 400 * 86_400_000);
        await service.sweepPortals(later, true);
        expect(db.guests).toHaveLength(1);
        expect(hotspot.users).toHaveLength(1);
        await service.revokeGuest(db.guests[0]!.id as string, false, later);
        await service.sweepPortals(new Date(later.getTime() + 2 * 86_400_000), true);
        expect(db.guests).toHaveLength(0);
    });

    it("gives a length beyond the old thirty days to the router as it is", async () => {
        setPlan({ mode: "register", terms: "", sessionMinutes: 60 * 24 * 90 });
        await register();
        expect(hotspot.users[0]).toMatchObject({ "limit-uptime": "90d" });
    });
});

describe("accounts only", () => {
    const account = { id: "u1", name: "Ana Lopez", email: "ana@example.com" };
    const deps = (extra: object = {}) => ({
        byId: async () => ({ ...account, bannedAt: null }),
        closed: async () => false,
        allow: async () => true,
        announce: async (userId: string) => void announced.push(userId),
        secret: () => "test-secret",
        now: () => NOW.getTime(),
        ...extra
    });
    const mac = "AA:BB:CC:00:11:22";
    const address = "10.99.20.50";
    const ref = { r: ROUTER, n: "guest1" };

    /** The link the guest page offers, and the ticket in it. */
    const ticketFor = async (from = address, via = deps()) => {
        const url = await service.signInLink(ref, { address: from, dst: "" }, via);
        const token = new URL(url!).searchParams.get("t")!;
        return (await service.readTicket(token, via))!;
    };
    /** The HTTPS half: the dashboard's sign-in proved the account, which confirms. */
    const submit = async (ticket: object, _extra: object = {}, via = deps()) =>
        ({ kind: "redirect", to: await service.grantReturn(ticket as never, account.id, via) }) as const;
    const grantOf = (to: string) => new URL(to).searchParams.get("g")!;
    /** Both halves: the HTTPS sign-in, then the grant presented on the guest network. */
    const enter = async (extra: object = {}, via = deps()) => {
        const entry = await submit(await ticketFor(address, via), extra, via);
        if (entry.kind === "redirect")
            await service.admitGrant(ref, grantOf(entry.to), address, via, NOW);
        return entry;
    };

    beforeEach(() => {
        hotspot.hosts = [{ "mac-address": mac, address }];
        hotspot.garden = [];
        hotspot.signInHost = "polaris.example.com";
    });
    beforeEach(() => setPlan({ mode: "both", access: "accounts", terms: "", sessionMinutes: 60 }));

    it("lets an account in like a registration, tied to the account", async () => {
        const entry = await enter();
        expect(entry.kind).toBe("redirect");
        expect(db.guests[0]).toMatchObject({ userId: "u1", name: "Ana Lopez", contactKind: "account" });
        expect(hotspot.users[0]).toMatchObject({ "limit-uptime": "1h" });
        expect(announced).toContain(account.id);
    });

    it("turns the registration form away: only accounts get in here", async () => {
        await expect(
            service.registerGuest(
                {
                    action: "register",
                    r: ROUTER,
                    n: "guest1",
                    name: "Ana Lopez",
                    contact: { kind: "email", value: "ana@example.com" },
                    mac: "",
                    dst: ""
                },
                NOW
            )
        ).rejects.toMatchObject({ code: "mode" });
        expect(hotspot.users).toHaveLength(0);
    });

    it("lets an account in on a network that lets anyone in", async () => {
        setPlan({ mode: "both", terms: "" });
        expect((await enter()).kind).toBe("redirect");
        expect(db.guests[0]).toMatchObject({ userId: "u1" });
    });

    it.each([
        ["register", "anyone"],
        ["register", "accounts"],
        ["voucher", "anyone"],
        ["voucher", "accounts"],
        ["both", "anyone"],
        ["both", "accounts"]
    ])("signs an account in with mode %s and access %s", async (mode, access) => {
        setPlan({ mode, access, terms: "", sessionMinutes: 60 });
        expect((await enter()).kind).toBe("redirect");
        expect(db.guests[0]).toMatchObject({ userId: "u1" });
        expect(hotspot.users).toHaveLength(1);
    });

    it("offers the sign-in over HTTPS only, and opens the walled garden to it", async () => {
        const url = await service.signInLink(ref, { address, dst: "" }, deps());
        expect(url).toMatch(/^https:\/\/polaris\.example\.com\/api\/router\/portal\/account\?t=/);
        await service.signInLink(ref, { address, dst: "" }, deps());
        expect(hotspot.garden).toHaveLength(1);
        expect(hotspot.garden[0]).toMatchObject({
            "dst-host": "polaris.example.com",
            "dst-port": "443",
            comment: "polaris:hs:guest1:signin"
        });
    });

    it("offers none with no public domain, or a device the router does not report", async () => {
        expect(await service.signInLink(ref, { address: "10.99.20.77", dst: "" }, deps())).toBeNull();
        hotspot.signInHost = null;
        expect(await service.signInLink(ref, { address, dst: "" }, deps())).toBeNull();
    });

    it("returns to the guest network over the portal, not to the router", async () => {
        const entry = await submit(await ticketFor());
        expect(entry.kind).toBe("redirect");
        if (entry.kind !== "redirect") return;
        expect(entry.to).toMatch(/^http:\/\/10\.99\.20\.\d+\/guest-portal\?r=/);
        expect(entry.to).not.toContain("right");
        expect(hotspot.users).toHaveLength(0);
    });

    it("admits only the device the grant names, so another never gets remembered", async () => {
        const entry = await submit(await ticketFor());
        if (entry.kind !== "redirect") throw new Error("no grant");
        hotspot.hosts.push({ "mac-address": "AA:BB:CC:00:11:33", address: "10.99.20.66" });
        await expect(
            service.admitGrant(ref, grantOf(entry.to), "10.99.20.66", deps(), NOW)
        ).rejects.toMatchObject({ code: "account" });
        expect(db.guests).toHaveLength(0);
        expect(
            await service.rememberedEntry(
                ref,
                { mac: "AA:BB:CC:00:11:33", address: "10.99.20.66", dst: "" },
                deps(),
                NOW
            )
        ).toBeNull();
    });

    it("takes a grant once, and not forged, late or for other terms", async () => {
        const seen = new Set<string>();
        const via = deps({
            allow: async (key: string) =>
                !key.startsWith("portal:grant:") || (!seen.has(key) && !!seen.add(key))
        });
        const entry = await submit(await ticketFor(address, via), {}, via);
        if (entry.kind !== "redirect") throw new Error("no grant");
        const grant = grantOf(entry.to);
        const admit = (token: string, with_ = via) =>
            service.admitGrant(ref, token, address, with_, NOW);
        await expect(admit(`${grant}x`)).rejects.toMatchObject({ code: "account" });
        await expect(
            admit(grant, deps({ now: () => NOW.getTime() + 200_000 }))
        ).rejects.toMatchObject({ code: "account" });
        await admit(grant);
        await expect(admit(grant)).rejects.toMatchObject({ code: "account" });
        setPlan({ mode: "both", access: "accounts", terms: "New rules", sessionMinutes: 60 });
        await expect(admit(grant)).rejects.toMatchObject({ code: "terms" });
        expect(db.guests).toHaveLength(1);
    });

    describe("invitations", () => {
        const hour = 3_600_000;
        const invite = (extra: object = {}): Row => ({
            id: "i1",
            userId: account.id,
            startsAt: new Date(NOW.getTime() - hour),
            endsAt: new Date(NOW.getTime() + 30 * 60_000),
            revokedAt: null,
            ...extra
        });
        beforeEach(() => setPlan({ mode: "both", access: "invited", terms: "", sessionMinutes: 600 }));

        it("gives no grant to an account that was not invited", async () => {
            await expect(enter()).rejects.toMatchObject({ code: "invite" });
            expect(db.guests).toHaveLength(0);
            expect(hotspot.users).toHaveLength(0);
        });

        it("lets the invited account in until the window ends, and audits it", async () => {
            db.invites = [invite()];
            await enter();
            expect(db.guests[0]).toMatchObject({ userId: "u1", expiresAt: invite().endsAt });
            expect(hotspot.users[0]).toMatchObject({ "limit-uptime": "30m" });
            expect(db.audited).toEqual(["router.portal.invite-granted"]);
        });

        it.each([
            ["not started", { startsAt: new Date(NOW.getTime() + hour) }],
            ["over", { endsAt: new Date(NOW.getTime() - 1000) }],
            ["revoked", { revokedAt: NOW }]
        ])("keeps the account out when the invitation is %s, whatever the network lets in", async (_, extra) => {
            db.invites = [invite(extra)];
            await expect(enter()).rejects.toMatchObject({ code: "invite" });
            setPlan({ mode: "both", access: "anyone", terms: "" });
            await expect(enter()).rejects.toMatchObject({ code: "invite" });
            expect(db.guests).toHaveLength(0);
        });

        it("refuses a grant made before the invitation was revoked", async () => {
            db.invites = [invite()];
            const entry = await submit(await ticketFor());
            db.invites = [invite({ revokedAt: NOW })];
            await expect(
                service.admitGrant(ref, grantOf(entry.to), address, deps(), NOW)
            ).rejects.toMatchObject({ code: "invite" });
        });

        it("does not let a remembered device back once revoked", async () => {
            db.invites = [invite()];
            await enter();
            db.invites = [invite({ revokedAt: NOW })];
            expect(
                await service.rememberedEntry(ref, { mac, address, dst: "" }, deps(), NOW)
            ).toBeNull();
        });

        it.each([
            ["not invited", []],
            ["not started", [invite({ startsAt: new Date(NOW.getTime() + hour) })]],
            ["over", [invite({ endsAt: new Date(NOW.getTime() - 1000) })]],
            ["revoked", [invite({ revokedAt: NOW })]]
        ])("refuses a device approval when the invitation is %s", async (_, invites) => {
            db.invites = invites;
            const device = { ...ref, mac, dst: "" };
            await expect(
                service.admitApproved(device, account.id, deps(), NOW)
            ).rejects.toMatchObject({ code: "invite" });
            expect(db.guests).toHaveLength(0);
            expect(hotspot.users).toHaveLength(0);
        });

        it("cuts a device approval at the window's end and audits it", async () => {
            db.invites = [invite()];
            await service.admitApproved({ ...ref, mac, dst: "" }, account.id, deps(), NOW);
            expect(hotspot.users[0]).toMatchObject({ "limit-uptime": "30m" });
            expect(db.audited).toEqual(["router.portal.invite-granted"]);
        });
    });

    describe("a device that signed in before", () => {
        const later = new Date(NOW.getTime() + 20 * 60_000);
        const remembered = (via = deps(), now = later, device: object = {}) =>
            service.rememberedEntry(
                { r: ROUTER, n: "guest1" },
                { mac, address, dst: "", ...device },
                via,
                now
            );

        beforeEach(async () => {
            await enter();
        });

        it("ignores a record whose MAC the router never confirmed", async () => {
            db.guests[0]!.macSeen = false;
            expect(await remembered()).toBeNull();
        });

        it("is not revived by forgetting whoever used the device after", async () => {
            setPlan({ mode: "both", terms: "", sessionMinutes: 60 });
            await service.registerGuest(
                {
                    action: "register",
                    r: ROUTER,
                    n: "guest1",
                    name: "Bo Diaz",
                    contact: { kind: "email", value: "bo@example.com" },
                    mac,
                    dst: ""
                },
                later,
                address
            );
            setPlan({ mode: "both", terms: "", sessionMinutes: 60 });
            const newest = db.guests.find((one) => one.userId === null);
            if (newest) await service.revokeGuest(newest.id as string, true, later);
            expect(db.guests).toHaveLength(1);
            expect(await remembered()).toBeNull();
        });

        it("is ended by a code redeemed on the device", async () => {
            db.vouchers.push({
                id: "v1",
                routerId: ROUTER,
                networkId: "guest1",
                code: "ABCDEFGHJK",
                expiresAt: new Date(NOW.getTime() + 86_400_000),
                revokedAt: null,
                firstUsedAt: null,
                startsAt: null
            });
            await service.redeemVoucher(
                { action: "voucher", r: ROUTER, n: "guest1", code: "ABCDEFGHJK", mac, dst: "" },
                later,
                address
            );
            expect(await remembered()).toBeNull();
        });

        it("is let in with the user it has, on a password that stays the same", async () => {
            const first = new URL((await remembered())!);
            const again = new URL((await remembered())!);
            expect(first.origin).toBe("http://10.99.20.1");
            expect(first.searchParams.get("username")).toBe(hotspot.users[0]!.name);
            expect(first.searchParams.get("password")).toBe(hotspot.users[0]!.password);
            expect(again.href).toBe(first.href);
            expect(hotspot.users).toHaveLength(1);
            expect(db.guests).toHaveLength(1);
        });

        it("gets its user back with only the time left", async () => {
            hotspot.users.length = 0;
            expect(await remembered()).toContain("/login?");
            expect(hotspot.users[0]).toMatchObject({
                "limit-uptime": "40m",
                comment: `polaris-portal:g:${db.guests[0]!.id}`
            });
        });

        it("is asked again once its access was ended or ran out", async () => {
            expect(await remembered(deps(), new Date(NOW.getTime() + 3_600_000))).toBeNull();
            await service.revokeGuest(db.guests[0]!.id as string, false, NOW);
            expect(await remembered()).toBeNull();
            expect(hotspot.users).toHaveLength(0);
        });

        it("is asked again when the account is gone, banned or shut down", async () => {
            const banned = async () => ({ ...account, bannedAt: NOW });
            expect(await remembered(deps({ byId: async () => null }))).toBeNull();
            expect(await remembered(deps({ byId: banned }))).toBeNull();
            expect(await remembered(deps({ closed: async () => true }))).toBeNull();
        });

        it("does not take a MAC the router sees at another address, or an unknown one", async () => {
            expect(await remembered(deps(), later, { address: "10.99.20.77" })).toBeNull();
            expect(await remembered(deps(), later, { mac: "AA:BB:CC:00:11:33" })).toBeNull();
            expect(await remembered(deps(), later, { mac: "" })).toBeNull();
        });

        it("is asked again on new terms and past the rate limit", async () => {
            expect(await remembered(deps({ allow: async () => false }))).toBeNull();
            setPlan({ mode: "both", terms: "New rules", sessionMinutes: 60 });
            expect(await remembered()).toBeNull();
        });

        it("is asked again when a later access of the device was not an account's", async () => {
            db.guests.push({
                ...db.guests[0]!,
                id: "other",
                userId: null,
                createdAt: new Date(NOW.getTime() + 60_000)
            });
            expect(await remembered()).toBeNull();
        });
    });

    it("shows the account's name among who is online", async () => {
        await enter();
        hotspot.active.push({
            ".id": "*A",
            user: hotspot.users[0]!.name!,
            server: "polaris-guest1",
            address: "10.99.20.50"
        });
        const sessions = await service.listSessions(ROUTER, "guest1");
        expect(sessions?.[0]).toMatchObject({ who: "Ana Lopez", account: true });
    });

    it("ends the access of an account that was banned, though it has no end", async () => {
        setPlan({ mode: "both", access: "accounts", terms: "", sessionMinutes: null });
        db.users = [{ id: "u1", bannedAt: null }];
        await enter();
        await service.sweepPortals(NOW, true);
        expect(hotspot.users).toHaveLength(1);
        db.users = [{ id: "u1", bannedAt: NOW }];
        await service.sweepPortals(new Date(NOW.getTime() + 400_000), true);
        expect(hotspot.users).toHaveLength(0);
    });

    it("lets staff revoke the account's access like any guest's", async () => {
        await enter();
        await service.revokeGuest(db.guests[0]!.id as string, false, NOW);
        expect(hotspot.users).toHaveLength(0);
        expect(db.guests[0]!.revokedAt).toEqual(NOW);
    });
});
