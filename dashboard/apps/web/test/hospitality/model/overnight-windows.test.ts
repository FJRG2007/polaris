/** A stretch past midnight belongs to the day it started on: "Friday 22:00 to 02:00" is Friday night. */

import { describe, expect, it } from "vitest";
import { inWindow } from "@polaris-app/hospitality/src/model/availability";
import { applyPromotions, type Promotion } from "@polaris-app/hospitality/src/model/promotions";

const friday = [5];

describe("days of a stretch past midnight", () => {
    it("runs into Saturday's small hours, not Friday's", () => {
        expect(inWindow(friday, 1320, 120, { day: 6, minute: 30, date: "2026-03-07" })).toBe(true);
        expect(inWindow(friday, 1320, 120, { day: 5, minute: 30, date: "2026-03-06" })).toBe(false);
        expect(inWindow(friday, 1320, 120, { day: 5, minute: 1380, date: "2026-03-06" })).toBe(true);
    });

    it("keeps a promotion's last night going past midnight", () => {
        const promo: Promotion = {
            id: "h", name: "Night", kind: "percent", value: 5000, buy: 0, pay: 0, productIds: [], categoryIds: [], slots: [], days: friday,
            fromMinute: 1320, toMinute: 120, startsOn: "2026-03-06", endsOn: "2026-03-06", channels: [], code: null, manual: false, active: true, position: 0
        };
        const off = (at: string) =>
            applyPromotions([{ id: "l", productId: null, categoryId: null, unitPrice: 600, quantity: 1, orderedAt: Date.parse(at) }], [promo], { channel: "dineIn", zone: "UTC" }).lines.get("l")?.off ?? 0;
        expect(off("2026-03-07T00:30:00Z")).toBe(300);
        expect(off("2026-03-06T00:30:00Z")).toBe(0);
    });
});
