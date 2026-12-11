/**
 * BUG-0180: a round sent with no network left the check, so the check read
 * "Order (0)" and a waiter took the round again; going back to a table opened
 * offline started a second check for it. The check reads its share of the queue.
 */

import { describe, expect, it } from "vitest";
import { queuedForCheck, type QueuedOp } from "@polaris-app/hospitality/src/model/offline-queue";

const line = (id: string) => ({ id, productId: `product-${id}`, quantity: 2, course: 1, seat: 0, modifierIds: [], note: "", set: [] });
const OPS: QueuedOp[] = [
    { id: "open:order-a", kind: "open", payload: { id: "order-a", venueId: "venue", tableId: "table-2", covers: 2, takeaway: false }, queuedAt: 1 },
    { id: "add:l1", kind: "add", payload: { orderId: "order-a", lines: [line("l1")] }, queuedAt: 2 },
    { id: "send:1", kind: "send", payload: { orderId: "order-a", course: null, hold: true }, queuedAt: 3 },
    { id: "add:l2", kind: "add", payload: { orderId: "order-a", lines: [line("l2"), line("l3")] }, queuedAt: 4 },
    { id: "add:l9", kind: "add", payload: { orderId: "order-b", lines: [line("l9")] }, queuedAt: 5 }
];

describe("the check's share of the offline queue", () => {
    it("reuses the order a table was opened as offline and shows its rounds", () => {
        const share = queuedForCheck(OPS, "table-2", null);
        expect(share.orderId).toBe("order-a");
        expect(share.lines.map((l) => l.id)).toEqual(["l1", "l2", "l3"]);
    });

    it("keeps an order the server already has and only adds its waiting lines", () => {
        const share = queuedForCheck(OPS, null, "order-b");
        expect(share.orderId).toBeNull();
        expect(share.lines.map((l) => l.id)).toEqual(["l9"]);
    });

    it("has nothing for a table with nothing queued, or an empty queue", () => {
        expect(queuedForCheck(OPS, "table-5", null)).toEqual({ orderId: null, lines: [] });
        expect(queuedForCheck([], "table-2", null)).toEqual({ orderId: null, lines: [] });
    });

    it("ignores a malformed payload instead of throwing", () => {
        const bad: QueuedOp[] = [{ id: "add:x", kind: "add", payload: { orderId: "order-a", lines: "nope" }, queuedAt: 1 }];
        expect(queuedForCheck(bad, null, "order-a").lines).toEqual([]);
    });
});
