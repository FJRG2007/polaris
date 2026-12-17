/**
 * Invitations do not keep people's addresses forever: one claimed or lapsed more
 * than a month ago is removed, one batch per pass, and nothing else is touched.
 */

import { beforeEach, expect, it, vi } from "vitest";

interface Row {
    id: string;
    claimedAt: Date | null;
    lapsesAt: Date;
    afterActions?: string | null;
}
type Where = {
    id?: { in: string[] };
    afterActions?: null;
    OR: { claimedAt?: { lt: Date }; lapsesAt?: { lt: Date } }[];
};

const NOW = new Date("2026-12-17T09:00:00Z");
const days = (count: number) => new Date(NOW.getTime() + count * 86_400_000);

let rows: Row[] = [];
const matches = (row: Row, where: Where) =>
    (where.id?.in.includes(row.id) ?? true) &&
    (where.afterActions === null ? (row.afterActions ?? null) === null : true) &&
    where.OR.some(({ claimedAt, lapsesAt }) =>
        claimedAt
            ? row.claimedAt !== null && row.claimedAt < claimedAt.lt
            : lapsesAt !== undefined && row.lapsesAt < lapsesAt.lt
    );

vi.mock("@polaris/db", () => ({
    prisma: {
        driveInvite: {
            findMany: async ({ where, take }: { where: Where; take: number }) =>
                rows.filter((row) => matches(row, where)).slice(0, take),
            deleteMany: async ({ where }: { where: Where }) => {
                const before = rows.length;
                rows = rows.filter((row) => !matches(row, where));
                return { count: before - rows.length };
            }
        }
    }
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "" }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/drive-acl-service", () => ({ setDriveAcl: vi.fn() }));
vi.mock("@/lib/drive-sharing", () => ({ shareRoleActions: vi.fn(), shareRoleOf: vi.fn() }));

const { pruneDriveInvites } = await import("@/lib/drive-invites");

beforeEach(() => {
    rows = [];
});

it("keeps a claimed invitation whose remainder is still to be put back", async () => {
    rows = [
        { id: "owed", claimedAt: days(-90), lapsesAt: days(-90), afterActions: '["read"]' },
        { id: "settled", claimedAt: days(-90), lapsesAt: days(-90) }
    ];
    expect(await pruneDriveInvites(NOW)).toEqual({ removed: 1, more: false });
    expect(rows.map((row) => row.id)).toEqual(["owed"]);
});

it("removes what ended over a month ago and keeps the rest", async () => {
    rows = [
        { id: "waiting", claimedAt: null, lapsesAt: days(5) },
        { id: "lapsed-lately", claimedAt: null, lapsesAt: days(-3) },
        { id: "lapsed-long-ago", claimedAt: null, lapsesAt: days(-31) },
        { id: "claimed-lately", claimedAt: days(-3), lapsesAt: days(20) },
        { id: "claimed-long-ago", claimedAt: days(-31), lapsesAt: days(300) }
    ];
    expect(await pruneDriveInvites(NOW)).toEqual({ removed: 2, more: false });
    expect(rows.map((row) => row.id)).toEqual(["waiting", "lapsed-lately", "claimed-lately"]);
});

it("takes one batch at a time and says when more are due", async () => {
    rows = Array.from({ length: 501 }, (_, index) => ({
        id: `old-${index}`,
        claimedAt: null,
        lapsesAt: days(-60)
    }));
    expect(await pruneDriveInvites(NOW)).toEqual({ removed: 500, more: true });
    expect(await pruneDriveInvites(NOW)).toEqual({ removed: 1, more: false });
    expect(await pruneDriveInvites(NOW)).toEqual({ removed: 0, more: false });
});
