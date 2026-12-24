/**
 * The limits service against a faked database: an install with no override
 * never reads anybody's memberships, the overrides table searches on the
 * server and drops overrides whose subject is gone, and a file overwritten in
 * place gives back only bytes that counted for the same person.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const GONE = "00000000-0000-4000-8000-000000000003";

let overrides: { id: string; scope: string; subjectId: string; limits: string }[] = [];
let users: { id: string; name: string; email: string }[] = [];
let meta: { creatorId: string | null; size: bigint | null } | null = null;
const memberships = vi.fn(async () => []);
const deleted: unknown[] = [];

vi.mock("@polaris/db", () => {
    const named = (rows: () => { id: string; name: string }[]) => ({
        findMany: async ({
            where
        }: {
            where: { id?: { in: string[] }; name?: { contains: string } };
        }) =>
            rows().filter(
                (row) =>
                    (!where.id || where.id.in.includes(row.id)) &&
                    (!where.name ||
                        row.name.toLowerCase().includes(where.name.contains.toLowerCase()))
            )
    });
    const prisma = {
        setting: { findUnique: async () => ({ value: JSON.stringify({ storageBytes: 100 }) }) },
        userRole: { findMany: memberships },
        groupMember: { findMany: memberships },
        organizationMember: { findMany: memberships },
        driveLimitOverride: {
            findFirst: async () => (overrides.length ? { id: overrides[0]!.id } : null),
            findMany: async ({ where }: { where: { subjectId?: { in: string[] } } }) =>
                overrides.filter(
                    (row) => !where.subjectId || where.subjectId.in.includes(row.subjectId)
                ),
            deleteMany: async (args: unknown) => {
                deleted.push(args);
                return { count: 1 };
            }
        },
        user: {
            findMany: async ({
                where
            }: {
                where: { id?: { in: string[] }; OR?: { name?: { contains: string } }[] };
            }) =>
                users.filter((row) => {
                    if (where.id) return where.id.in.includes(row.id);
                    const q = where.OR?.[0]?.name?.contains.toLowerCase() ?? "";
                    return (
                        row.name.toLowerCase().includes(q) || row.email.toLowerCase().includes(q)
                    );
                })
        },
        group: named(() => []),
        role: named(() => []),
        organization: named(() => []),
        driveItemMeta: {
            aggregate: async () => ({ _sum: { size: 95n } }),
            findUnique: async () => meta
        },
        driveUploadReservation: {
            deleteMany: async () => ({ count: 0 }),
            aggregate: async () => ({ _sum: { bytes: null } }),
            create: async () => ({ id: "held" })
        },
        $executeRaw: async () => 0,
        $transaction: (run: (tx: unknown) => Promise<unknown>) => run(prisma)
    };
    return { prisma };
});
vi.mock("@/lib/storage-service", () => ({ getDriver: async () => ({}) }));

const { forgetSettingReads } = await import("@/lib/setting-store");
const service = await import("@/lib/drive/limits-service");

beforeEach(() => {
    overrides = [];
    users = [];
    meta = null;
    deleted.length = 0;
    memberships.mockClear();
    forgetSettingReads();
});

describe("the Drive limits service", () => {
    it("never reads anybody's memberships while no override exists", async () => {
        const resolved = await service.limitsForUser(USER);
        expect(resolved.limits.storageBytes).toBe(100);
        expect(memberships).not.toHaveBeenCalled();
    });

    it("searches the overrides by their subject's name on the server", async () => {
        users = [
            { id: USER, name: "Ada", email: "ada@example.invalid" },
            { id: OTHER, name: "Grace", email: "grace@example.invalid" }
        ];
        overrides = [
            { id: "b", scope: "user", subjectId: OTHER, limits: "{}" },
            { id: "a", scope: "user", subjectId: USER, limits: "{}" }
        ];
        const found = await service.listOverrides(null, "grace");
        expect(found.rows.map((row) => row.subjectName)).toEqual(["Grace"]);
        expect((await service.listOverrides(null, "nobody")).rows).toEqual([]);
    });

    it("drops an override whose subject no longer exists instead of listing its id", async () => {
        users = [{ id: USER, name: "Ada", email: "ada@example.invalid" }];
        overrides = [
            { id: "b", scope: "user", subjectId: GONE, limits: "{}" },
            { id: "a", scope: "user", subjectId: USER, limits: "{}" }
        ];
        const page = await service.listOverrides(null);
        expect(page.rows.map((row) => row.subjectId)).toEqual([USER]);
        expect(deleted).toEqual([{ where: { id: { in: ["b"] } } }]);
    });

    it("gives back an overwritten file's bytes only when they counted for the same person", async () => {
        meta = { creatorId: OTHER, size: 50n };
        const theirs = await service.reserveUpload(USER, {
            connectionId: "c",
            path: "f",
            declared: 10
        });
        expect(theirs.refused).toBe(true);
        meta = { creatorId: USER, size: 50n };
        const mine = await service.reserveUpload(USER, {
            connectionId: "c",
            path: "f",
            declared: 10
        });
        expect(mine.refused).toBe(false);
        expect(mine.maxBytes).toBe(10);
    });
});
