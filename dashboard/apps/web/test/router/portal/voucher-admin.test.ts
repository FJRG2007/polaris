/**
 * The table of codes, with the database and the router in memory: search, status
 * cut and cursor pages, the actions over many codes, what the router counted, the
 * CSV, and the overlay drawn before the server answers.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { networkPlanSchema } from "@/lib/router/equipment/networks";

const ROUTER = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";
const NOW = new Date("2030-01-10T12:00:00Z");
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({ vouchers: [] as Record<string, unknown>[] }));
const hotspot = vi.hoisted(() => ({
    users: [] as Record<string, string>[],
    active: [] as Record<string, string>[]
}));

const time = (value: unknown) => (value instanceof Date ? value.getTime() : value);

/** As much of Prisma's `where` as the table asks for. */
function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, want]) => {
        if (key === "AND") return (want as Row[]).every((one) => matches(row, one));
        if (key === "OR") return (want as Row[]).some((one) => matches(row, one));
        const have = time(row[key] ?? null) as never;
        if (want === null || typeof want !== "object" || want instanceof Date)
            return have === time(want);
        const test = want as Row;
        if ("in" in test) return (test.in as unknown[]).includes(have);
        if ("not" in test) return have !== time(test.not);
        if ("contains" in test)
            return (
                typeof have === "string" &&
                (have as string).toLowerCase().includes(String(test.contains).toLowerCase())
            );
        if (have === null) return false;
        const [op, value] = Object.entries(test)[0]!;
        const against = time(value) as never;
        return op === "gt"
            ? have > against
            : op === "gte"
              ? have >= against
              : op === "lt"
                ? have < against
                : have <= against;
    });
}

type Order = Record<string, "asc" | "desc" | { sort: "asc" | "desc"; nulls: "last" }>;

function ordered(rows: Row[], orderBy: Order[]): Row[] {
    return [...rows].sort((a, b) => {
        for (const one of orderBy) {
            const [key, how] = Object.entries(one)[0]!;
            const direction = typeof how === "string" ? how : how.sort;
            const left = time(a[key] ?? null) as never;
            const right = time(b[key] ?? null) as never;
            if (left === right) continue;
            if (left === null) return 1;
            if (right === null) return -1;
            return (left < right ? -1 : 1) * (direction === "asc" ? 1 : -1);
        }
        return 0;
    });
}

vi.mock("@polaris/db", () => ({
    prisma: {
        routerPortalVoucher: {
            findMany: async ({ where, orderBy, take }: { where: Row; orderBy?: Order[]; take?: number }) =>
                ordered(
                    db.vouchers.filter((row) => matches(row, where)),
                    orderBy ?? []
                )
                    .slice(0, take)
                    .map((row) => ({ ...row })),
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const found = db.vouchers.filter((row) => matches(row, where));
                for (const row of found) Object.assign(row, data);
                return { count: found.length };
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const before = db.vouchers.length;
                db.vouchers = db.vouchers.filter((row) => !matches(row, where));
                return { count: before - db.vouchers.length };
            }
        },
        $transaction: async (all: Promise<unknown>[]) => Promise.all(all)
    }
}));

const plan = networkPlanSchema.parse({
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
            portal: { mode: "voucher" }
        }
    ]
});

vi.mock("@/lib/router/equipment/network-service", () => ({ storedPlan: async () => plan }));
vi.mock("@/lib/router/equipment/service", () => ({
    findEquipment: async () => ({ id: ROUTER, kind: "routeros", name: "Router" }),
    storedEquipment: async () => [],
    routerOf: () => ({
        list: async (menu: string) =>
            menu === "/ip/hotspot/user" ? [...hotspot.users] : [...hotspot.active],
        remove: async (menu: string, one: string) => {
            const list = menu === "/ip/hotspot/user" ? hotspot.users : hotspot.active;
            list.splice(
                list.findIndex((row) => row[".id"] === one),
                1
            );
        }
    })
}));

const admin = await import("@/lib/router/portal/voucher-admin");
const { vouchersCsv } = await import("@/lib/router/portal/voucher-csv");
const { applyPatch, optimisticPatch } = await import("@/lib/router/portal/voucher-optimistic");

const voucher = (n: number, extra: Row = {}): Row => ({
    id: id(n),
    routerId: ROUTER,
    networkId: "guest1",
    code: `ABCDEFGHJ${n}`,
    label: "",
    assignedName: null,
    assignedContact: null,
    limitMinutes: 60,
    limitMegabytes: null,
    devices: 1,
    startsAt: null,
    expiresAt: new Date("2030-01-20T00:00:00Z"),
    firstUsedAt: null,
    revokedAt: null,
    spentAt: null,
    usedSeconds: null,
    usedBytes: null,
    createdAt: new Date(NOW.getTime() - n * 1000),
    ...extra
});

const ref = { r: ROUTER, n: "guest1" };
const page = (params: object = {}) => admin.listVoucherPage({ ...ref, ...params }, NOW);
const ids = async (params: object) => (await page(params)).items.map((one) => one.id);
const bulk = (op: object, chosen: number[]) =>
    admin.bulkVouchers({ ...ref, ids: chosen.map(id), ...op }, NOW);

beforeEach(() => {
    db.vouchers = [];
    hotspot.users = [];
    hotspot.active = [];
});

describe("searching, cutting and paging", () => {
    it("finds by code as printed, name, contact and note", async () => {
        db.vouchers = [
            voucher(2, { assignedName: "Ana Lopez" }),
            voucher(3, { assignedContact: "+34600111222" }),
            voucher(4, { label: "Wedding" })
        ];
        expect(await ids({ query: "abcde-fghj2" })).toEqual([id(2)]);
        expect(await ids({ query: "lopez" })).toEqual([id(2)]);
        expect(await ids({ query: "+34 600 111" })).toEqual([id(3)]);
        expect(await ids({ query: "wedd" })).toEqual([id(4)]);
    });

    it("cuts by status", async () => {
        db.vouchers = [
            voucher(2),
            voucher(3, { firstUsedAt: NOW }),
            voucher(4, { spentAt: NOW, firstUsedAt: NOW }),
            voucher(5, { revokedAt: NOW }),
            voucher(6, { expiresAt: new Date("2030-01-01T00:00:00Z") })
        ];
        for (const [status, n] of [
            ["unused", 2],
            ["used", 3],
            ["spent", 4],
            ["revoked", 5],
            ["expired", 6]
        ] as const)
            expect(await ids({ filter: { status } })).toEqual([id(n)]);
    });

    it("walks every row once, empty values last", async () => {
        db.vouchers = [
            voucher(2, { assignedName: "Bea" }),
            voucher(3),
            voucher(4, { assignedName: "Ana" }),
            voucher(5),
            voucher(6, { assignedName: "Bea" })
        ];
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const read: Awaited<ReturnType<typeof page>> = await page({
                filter: { sort: "assignedName", direction: "asc" },
                limit: 1,
                cursor
            });
            seen.push(...read.items.map((one) => one.id));
            cursor = read.next;
        } while (cursor);
        expect(seen).toEqual([4, 2, 6, 3, 5].map(id));
    });

    it("keeps what the router counted, and marks a reached limit used up", async () => {
        db.vouchers = [voucher(2, { firstUsedAt: NOW })];
        hotspot.users = [
            {
                ".id": "*1",
                name: "ABCDEFGHJ2",
                comment: `polaris-portal:v:${id(2)}:1800:100`,
                uptime: "30m",
                "bytes-in": "5",
                "bytes-out": "7"
            }
        ];
        const { USER_COMMENT } = await import("@/lib/router/portal/hotspot");
        hotspot.users[0]!.comment = `${USER_COMMENT}v:${id(2)}:1800:100`;
        hotspot.active = [{ ".id": "*A", user: "ABCDEFGHJ2", server: "polaris-guest1" }];
        const [row] = (await page()).items;
        expect(row).toMatchObject({ usedSeconds: 3600, usedBytes: 112, online: 1, status: "spent" });
    });
});

describe("acting on many codes", () => {
    it("revokes the chosen ones and takes their users and sessions off the router", async () => {
        db.vouchers = [voucher(2), voucher(3), voucher(4)];
        hotspot.users = [2, 3, 4].map((n) => ({ ".id": `*${n}`, name: `ABCDEFGHJ${n}` }));
        hotspot.active = [{ ".id": "*A", user: "ABCDEFGHJ3", server: "polaris-guest1" }];
        expect(await bulk({ op: "revoke" }, [2, 3])).toBe(2);
        expect(db.vouchers.map((one) => one.revokedAt)).toEqual([NOW, NOW, null]);
        expect(hotspot.users.map((one) => one.name)).toEqual(["ABCDEFGHJ4"]);
        expect(hotspot.active).toHaveLength(0);
    });

    it("assigns and edits, normalized, and refuses a contact that is neither", async () => {
        db.vouchers = [voucher(2, { label: "kept" }), voucher(3)];
        await bulk(
            { op: "assign", assignedName: "  ana   lopez ", assignedContact: " Ana@Example.COM " },
            [2, 3]
        );
        expect(db.vouchers[0]).toMatchObject({
            assignedName: "Ana Lopez",
            assignedContact: "ana@example.com",
            label: "kept"
        });
        await bulk({ op: "edit", label: " VIP ", assignedName: "", assignedContact: "" }, [3]);
        expect(db.vouchers[1]).toMatchObject({
            label: "VIP",
            assignedName: null,
            assignedContact: null
        });
        await expect(
            bulk({ op: "assign", assignedName: "", assignedContact: "nobody" }, [2])
        ).rejects.toThrow();
    });

    it("extends from the later of the end and now, skipping revoked ones", async () => {
        const past = new Date("2030-01-01T00:00:00Z");
        db.vouchers = [voucher(2), voucher(3, { expiresAt: past }), voucher(4, { revokedAt: NOW })];
        expect(await bulk({ op: "extend", days: 2 }, [2, 3, 4])).toBe(2);
        expect(db.vouchers.map((one) => (one.expiresAt as Date).toISOString())).toEqual([
            "2030-01-22T00:00:00.000Z",
            "2030-01-12T12:00:00.000Z",
            "2030-01-20T00:00:00.000Z"
        ]);
    });

    it("deletes only codes of that network, and bounds the selection", async () => {
        db.vouchers = [voucher(2), voucher(3, { networkId: "other" })];
        expect(await bulk({ op: "delete" }, [2, 3])).toBe(1);
        expect(db.vouchers.map((one) => one.id)).toEqual([id(3)]);
        await expect(
            admin.bulkVouchers({ ...ref, op: "delete", ids: Array(501).fill(id(2)) })
        ).rejects.toThrow();
    });
});

describe("the CSV and the optimistic overlay", () => {
    it("defuses a cell a spreadsheet would run", async () => {
        db.vouchers = [
            voucher(2, {
                assignedName: '=HYPERLINK("x")',
                assignedContact: "+34600111222",
                label: "@cmd"
            }),
            voucher(3, { label: "-1+1" })
        ];
        const csv = vouchersCsv(["h"], (await page()).items, (status) => status);
        expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
        expect(csv).toContain(`"'+34600111222"`);
        expect(csv).toContain(`"'@cmd"`);
        expect(csv).toContain(`"'-1+1"`);
    });

    it("draws the change and leaves the rows read untouched", async () => {
        db.vouchers = [voucher(2), voucher(3)];
        const rows = (await page()).items;
        const revoked = applyPatch(rows, optimisticPatch([rows[0]!], { op: "revoke" }, NOW));
        expect(revoked.map((one) => one.status)).toEqual(["revoked", "unused"]);
        const gone = applyPatch(rows, optimisticPatch([rows[0]!], { op: "delete" }, NOW));
        expect(gone).toHaveLength(1);
        expect(applyPatch(rows, new Map())).toBe(rows);
        expect(rows[0]!.status).toBe("unused");
    });
});
