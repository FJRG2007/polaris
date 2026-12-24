/**
 * An offer limited to an area (happy hour at the bar) runs on a check at a
 * table of that area, read from the table where the check is now, and not on
 * a check at a table of another area.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ Prisma: {}, prisma: {} }));
vi.mock("@polaris-app/hospitality/src/lib/delivery", () => ({
    keepDeliveryFee: vi.fn(async () => undefined)
}));

const { repriceOrder } = await import("@polaris-app/hospitality/src/lib/pricing");

const BAR = "area-bar";
const DINING = "area-dining";
const happyHour = {
    id: "promo-1",
    name: "Happy hour",
    kind: "percent",
    value: 5000,
    buy: 0,
    pay: 0,
    productIds: [],
    categoryIds: [],
    slots: [],
    days: [],
    fromMinute: null,
    toMinute: null,
    startsOn: null,
    endsOn: null,
    channels: [],
    code: null,
    manual: false,
    active: true,
    position: 0,
    areaIds: [BAR]
};

function tx(tableArea: string | null) {
    const update = vi.fn(async () => ({}));
    const client = {
        hospitalityOrder: {
            findUnique: vi.fn(async () => ({
                venueId: "venue-1",
                tableId: "table-1",
                areaId: null,
                promoCode: null,
                promoIds: [],
                status: "open",
                channel: "table",
                payments: [],
                lines: [
                    {
                        id: "line-1",
                        productId: "product-1",
                        unitPrice: 400,
                        quantity: 1,
                        modifiers: [],
                        discount: null,
                        status: "pending",
                        createdAt: new Date(),
                        promoOff: 0,
                        promoName: "",
                        setOf: null
                    }
                ]
            }))
        },
        hospitalityPromotion: { findMany: vi.fn(async () => [happyHour]) },
        hospitalityVenue: {
            findUnique: vi.fn(async () => ({ promoStacking: "best", timeZone: "", country: "ES" }))
        },
        hospitalityProduct: {
            findMany: vi.fn(async () => [{ id: "product-1", categoryId: null }])
        },
        hospitalityTable: { findUnique: vi.fn(async () => ({ room: { areaId: tableArea } })) },
        hospitalityArea: {
            findUnique: vi.fn(async () =>
                tableArea
                    ? {
                          id: tableArea,
                          menuMode: "all",
                          surchargeKind: "",
                          surchargeValue: 0,
                          minimumSpend: 0
                      }
                    : null
            )
        },
        hospitalityOrderLine: { update }
    };
    return { client: client as never, update };
}

describe("an offer limited to an area", () => {
    it("runs on a check at a table of that area", async () => {
        const { client, update } = tx(BAR);
        await repriceOrder(client, "order-1");
        expect(update).toHaveBeenCalledWith({
            where: { id: "line-1" },
            data: { promoOff: 200, promoName: "Happy hour" }
        });
    });

    it("does not run on a check at a table of another area", async () => {
        const { client, update } = tx(DINING);
        await repriceOrder(client, "order-1");
        expect(update).not.toHaveBeenCalled();
    });
});
