/** A sent line removed and put back reaches the station again: its VOID paper said it was off. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>
}));

vi.mock("@polaris/db", async () => {
    const { serviceDb } = await import("../helpers/service-db");
    db.current = serviceDb();
    return {
        Prisma: { DbNull: null, AnyNull: null, PrismaClientKnownRequestError: class extends Error {} },
        prisma: db.current.prisma
    };
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");

const actor = { id: "u", name: "Ana" };
const approve = async () => ({ id: "m", name: "Marta", via: "account" as const });
const add = (model: string, row: Record<string, unknown>) => db.current!.rows(model).push(row);

beforeEach(() => {
    db.current!.reset();
    add("hospitalityOrder", { id: "o1", venueId: "v", tableId: null, status: "open", version: 1, taxIncluded: true, serviceBp: 0, discount: null, channel: "", promoCode: "", promoIds: [], voucherId: null, covers: 1 });
    add("hospitalityOrderLine", {
        id: "soup", orderId: "o1", productId: null, name: "Soup", unitPrice: 500, quantity: 1, taxRateBp: 1000, modifiers: [], note: "", course: 0, seat: 0,
        station: "kitchen", status: "sent", discount: null, byName: "Ana", setOf: null, setName: "", remakeOf: null, surcharge: 0, promoOff: 0, promoName: "",
        held: false, round: 0, createdAt: new Date()
    });
});

const remove = () => orders.removeLine("soup", actor, undefined, "Wrong table", approve as never);
const audited = () => {
    for (const event of db.current!.rows("hospitalityAuditEvent")) event.at ??= new Date();
};

describe("undoing the removal of a sent line", () => {
    it("answers the lines to print again, and a second removal prints its own VOID", async () => {
        const first = await remove();
        audited();
        expect(await orders.restoreLine("soup", actor)).toEqual({ orderId: "o1", fired: ["soup"] });
        const second = await remove();
        expect(second!.key).not.toBe(first!.key);
    });
});
