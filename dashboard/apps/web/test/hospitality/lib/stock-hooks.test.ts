/**
 * When stock leaves, from the order's side: Send takes the stock of the lines
 * it fired (and only those), a remake takes again as waste with its reason,
 * and a void after Send takes nothing and gives nothing back - the dish was
 * made. A retried Send fires nothing and so takes nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const L1 = "0196f1d2-0000-7000-8000-0000000000a1";
const L2 = "0196f1d2-0000-7000-8000-0000000000a2";
const REMAKE = "0196f1d2-0000-7000-8000-0000000000b1";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    lines: [] as Row[],
    takeStock: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityPayment: { findMany: vi.fn(async () => []) },
        hospitalityPrintJob: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
        hospitalityOrderLine: {
            findMany: vi.fn(async () => db.lines.filter((l) => l.status !== "void")),
            updateMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
                for (const l of db.lines) if (where.id.in.includes(l.id as string) && l.status === "pending") l.status = "sent";
                return { count: where.id.in.length };
            }),
            createMany: vi.fn(async ({ data }: { data: Row[] }) => {
                const fresh = data.filter((d) => !db.lines.some((l) => l.id === d.id));
                db.lines.push(...fresh);
                return { count: fresh.length };
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.lines.find((l) => l.id === where.id)!, data)),
            delete: vi.fn(async () => ({}))
        },
        // The kitchen screen, as every venue had before preparation modes.
        hospitalityVenue: { findUnique: vi.fn(async () => ({ prepStep: true, prepMode: "screen" })) },
        hospitalityStation: { findMany: vi.fn(async () => []) }
    };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityPayment: { findMany: vi.fn(async () => []) }, hospitalityOrderLine: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.lines.find((l) => l.id === where.id) ?? null) },
            hospitalityOrder: { findUnique: vi.fn(async () => ({ id: ORDER, venueId: "v", status: "open", taxIncluded: true, tableId: null, serviceBp: 0 })) },
            // The venue's preparation mode: the kitchen screen, as every venue had before modes.
            hospitalityVenue: { findUnique: vi.fn(async () => ({ prepStep: true, prepMode: "screen" })) },
            hospitalityStation: { findMany: vi.fn(async () => []) },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", () => ({ repriceOrder: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: db.takeStock }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: vi.fn(async () => undefined), touchOrder: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { remakeInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const waiter = { id: "u", name: "Ana" };
const line = (id: string, status: string): Row => ({ id, orderId: ORDER, productId: "p", name: "Burger", unitPrice: 1000, taxRateBp: 1000, quantity: 1, modifiers: [], note: "", course: 0, seat: 0, station: "kitchen", status, createdAt: new Date(), sentAt: null, readyAt: null, stockAt: null });

describe("hospitality stock follows the order", () => {
    beforeEach(() => {
        db.lines = [line(L1, "pending"), line(L2, "sent")];
        db.takeStock.mockClear();
    });

    it("Send takes the stock of the lines it fired, and a retry takes none", async () => {
        await orders.fireLines(ORDER, null, waiter);
        expect(db.takeStock).toHaveBeenCalledWith("v", { lineIds: [L1] }, waiter);
        db.takeStock.mockClear();
        await orders.fireLines(ORDER, null, waiter);
        expect(db.takeStock).not.toHaveBeenCalled();
    });

    it("a remake takes again, as waste with its reason", async () => {
        await orders.remakeLine(remakeInput.parse({ id: REMAKE, lineId: L2, reason: "Sent back" }), waiter);
        expect(db.takeStock).toHaveBeenCalledWith("v", { lineIds: [REMAKE] }, waiter, "waste", "Sent back");
    });

    it("a void after Send neither takes nor gives back stock", async () => {
        const approve = vi.fn(async () => ({ id: "m", name: "Marta", via: "account" as const }));
        await orders.removeLine(L2, waiter, undefined, "Wrong dish", approve);
        expect(db.lines.find((l) => l.id === L2)!.status).toBe("void");
        expect(db.takeStock).not.toHaveBeenCalled();
    });
});
