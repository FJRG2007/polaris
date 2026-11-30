/**
 * Two waiters tapping the same free table at once: the database keeps one
 * live check per table, and the insert of the second one is skipped (not
 * refused) by that index. The second waiter lands on the first one's check,
 * never on the id they made, which was never stored; a replay of a check
 * already stored still answers its own id.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TABLE = "0196f1d2-0000-7000-8000-0000000000b1";
const MINE = "0196f1d2-0000-7000-8000-0000000000b2";
const THEIRS = "0196f1d2-0000-7000-8000-0000000000b3";

const db = vi.hoisted(() => ({
    stored: new Set<string>(),
    /** The check another device opened between this one's look and its insert. */
    live: null as string | null,
    audit: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => {
    const tx = {
        hospitalityTable: { updateMany: vi.fn(async () => ({ count: 0 })) },
        hospitalityVenue: { findUnique: vi.fn(async () => ({ pricesIncludeTax: true, serviceBp: 0 })) },
        hospitalityOrder: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.stored.has(where.id) ? { id: where.id } : null)),
            // The table's one live check is taken: the row is skipped, as ON CONFLICT DO NOTHING does.
            createMany: vi.fn(async () => ({ count: 0 }))
        }
    };
    let looked = false;
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            hospitalityTable: { findFirst: vi.fn(async () => ({ id: TABLE })) },
            hospitalityOrder: {
                findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (db.stored.has(where.id) ? { id: where.id, venueId: "v" } : null)),
                // Free when first looked at; the other device's check after.
                findFirst: vi.fn(async () => {
                    const first = !looked;
                    looked = true;
                    return first || !db.live ? null : { id: db.live };
                })
            },
            $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(tx)),
            reset: () => {
                looked = false;
            }
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const { prisma } = (await import("@polaris/db")) as unknown as { prisma: { reset: () => void } };
const waiter = { id: "u", name: "Ana" };
const open = (id: string) => orders.openOrder({ id, venueId: "v", tableId: TABLE, label: "", covers: 2, takeaway: false }, waiter);

describe("two waiters opening the same table at once", () => {
    beforeEach(() => {
        db.stored = new Set();
        db.live = null;
        prisma.reset();
    });

    it("lands the second on the check the first opened", async () => {
        db.live = THEIRS;
        db.stored.add(THEIRS);
        await expect(open(MINE)).resolves.toBe(THEIRS);
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("refuses, rather than answering an id never stored, when that check is gone again", async () => {
        await expect(open(MINE)).rejects.toMatchObject({ key: "orders.changed" });
    });
});
