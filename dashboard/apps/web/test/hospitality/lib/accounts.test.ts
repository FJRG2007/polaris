/**
 * House accounts: a check charged to a tab closes like any payment, within
 * the account's limit and only for an open account of the same venue; paying
 * a tab off never takes more than it owes, counts cash in the drawer, and a
 * replayed settlement is stored once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = "0196f1d2-0000-7000-8000-0000000000a1";
const SETTLE = "0196f1d2-0000-7000-8000-0000000000a2";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    account: { venueId: "v", closedAt: null as Date | null, limit: 0 },
    charged: 0,
    settled: 0,
    refunded: 0,
    settlements: new Set<string>()
}));

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityAccount: {
            findUnique: vi.fn(async () => db.account),
            findUniqueOrThrow: vi.fn(async () => db.account),
            update: vi.fn(async () => ({})),
            updateMany: vi.fn(async ({ where }: { where: { venueId: string } }) => ({ count: where.venueId === db.account.venueId ? 1 : 0 }))
        },
        hospitalityPayment: { aggregate: vi.fn(async () => ({ _sum: { amount: db.charged } })) },
        hospitalityAccountSettlement: {
            aggregate: vi.fn(async () => ({ _sum: { amount: db.settled } })),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.settlements.has(where.id) ? { id: where.id } : null)),
            create: vi.fn(async ({ data }: { data: { id: string; amount: number } }) => (db.settlements.add(data.id), (db.settled += data.amount), data))
        },
        hospitalityRefund: { aggregate: vi.fn(async () => ({ _sum: { amount: db.refunded } })) },
        hospitalityShift: { updateMany: vi.fn(async () => ({ count: 1 })), findFirst: vi.fn(async () => ({ id: "s", venueId: "v" })) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const accounts = await import("@polaris-app/hospitality/src/lib/accounts");
const { payInput } = await import("@polaris-app/hospitality/src/model/till-schemas");
const { shiftReport } = await import("@polaris-app/hospitality/src/model/cash");
const { prisma } = await import("@polaris/db");
const manager = { id: "u", name: "Ana" };
const tx = prisma as never;

describe("hospitality house accounts", () => {
    beforeEach(() => {
        db.account = { venueId: "v", closedAt: null, limit: 0 };
        db.charged = 0;
        db.settled = 0;
        db.settlements.clear();
        db.audit.mockClear();
    });

    it("a charge to a tab names its account, carries no tip, and nothing else names one", () => {
        const base = { id: SETTLE, amount: 1000, lineIds: [] };
        const ok = (p: object) => payInput.safeParse({ orderId: ACCOUNT, payments: [{ ...base, ...p }] }).success;
        expect(ok({ method: "account", accountId: ACCOUNT })).toBe(true);
        expect(ok({ method: "account" })).toBe(false);
        expect(ok({ method: "account", accountId: ACCOUNT, tip: 100 })).toBe(false);
        expect(ok({ method: "card", accountId: ACCOUNT })).toBe(false);
        expect(ok({ method: "card" })).toBe(true);
    });

    it("charges within the limit and refuses over it, a closed account, or another venue's", async () => {
        db.account.limit = 5000;
        db.charged = 3000;
        await expect(accounts.chargeable(tx, ACCOUNT, "v", 2000)).resolves.toBeUndefined();
        await expect(accounts.chargeable(tx, ACCOUNT, "v", 2001)).rejects.toMatchObject({ key: "accounts.overLimit" });
        await expect(accounts.chargeable(tx, ACCOUNT, "other", 1)).rejects.toMatchObject({ key: "accounts.gone" });
        db.account.closedAt = new Date();
        await expect(accounts.chargeable(tx, ACCOUNT, "v", 1)).rejects.toMatchObject({ key: "accounts.gone" });
    });

    it("settles at most what is owed, audits it, and a replay is taken once", async () => {
        db.charged = 2500;
        await expect(accounts.settleAccount({ id: SETTLE, accountId: ACCOUNT, method: "cash", amount: 2600 }, manager)).rejects.toMatchObject({ key: "accounts.overpaid" });
        await expect(accounts.settleAccount({ id: SETTLE, accountId: ACCOUNT, method: "cash", amount: 1000 }, manager)).resolves.toBe(1500);
        await expect(accounts.settleAccount({ id: SETTLE, accountId: ACCOUNT, method: "cash", amount: 1000 }, manager)).resolves.toBe(1500);
        expect(db.settled).toBe(1000);
        expect(db.audit).toHaveBeenCalledOnce();
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "account.settle", subjectId: ACCOUNT }));
    });

    it("refuses to close an account that still owes", async () => {
        db.charged = 100;
        const input = { id: ACCOUNT, venueId: "v", name: "Luis", phone: "", note: "", limit: 0, closed: true };
        await expect(accounts.saveAccount(input, manager)).rejects.toMatchObject({ key: "accounts.stillOwes" });
    });

    it("the Z counts cash paid against tabs in the drawer, and shows it apart from sales", () => {
        const report = shiftReport({
            float: 1000,
            orders: [],
            payments: [{ method: "account", amount: 2500, tip: 0 }],
            moves: [],
            settlements: [{ method: "cash", amount: 700 }, { method: "card", amount: 300 }]
        });
        expect(report.expected).toBe(1700);
        expect(report.settled).toEqual([{ method: "cash", amount: 700 }, { method: "card", amount: 300 }]);
        expect(report.byMethod).toEqual([{ method: "account", amount: 2500, count: 1 }]);
    });
});
