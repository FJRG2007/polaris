/**
 * A round with an item that ran out while it sat on the waiter's screen
 * (86'd on another device). The server refuses its add; the round must stay on
 * the screen to take that item off and send again, not vanish with nothing
 * sent. A round that went through, or was queued offline, leaves the screen.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris-app/hospitality/src/actions/till", () => ({}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ addLinesAction: vi.fn(), openOrderAction: vi.fn(), sendLinesAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ reportReach: vi.fn(), reportWaiting: vi.fn() }));

const { refusedAny } = await import("@polaris-app/hospitality/src/screens/offline");
const { flush, memoryStore } = await import("@polaris-app/hospitality/src/model/offline-queue");

const round = [
    { id: "open:o1", kind: "open", payload: {}, queuedAt: 1 },
    { id: "add:l1", kind: "add", payload: {}, queuedAt: 2 },
    { id: "send:s1", kind: "send", payload: {}, queuedAt: 3 }
];
const kept = round.filter((op) => op.kind !== "send").map((op) => op.id);

async function submit(answer: (id: string) => { status: "ok" } | { status: "refused"; error: string } | { status: "offline" }) {
    const store = memoryStore();
    for (const op of round) await store.put(op);
    const result = await flush(store, async (op) => answer(op.id));
    return { refusedIds: result.refused.map((r) => r.op.id), left: result.left };
}

describe("hospitality round with a sold-out item", () => {
    it("stays on the screen when its add is refused", async () => {
        const result = await submit((id) => (id === "add:l1" ? { status: "refused", error: "Tapa de tortilla is sold out." } : { status: "ok" }));
        expect(refusedAny(result, kept)).toBe(true);
    });

    it("stays when the table could not be opened either", async () => {
        const result = await submit((id) => (id === "open:o1" ? { status: "refused", error: "x" } : { status: "refused", error: "y" }));
        expect(refusedAny(result, kept)).toBe(true);
    });

    it("leaves when it went through, or when it waits offline", async () => {
        expect(refusedAny(await submit(() => ({ status: "ok" })), kept)).toBe(false);
        const offline = await submit(() => ({ status: "offline" }));
        expect(offline.left).toBe(3);
        expect(refusedAny(offline, kept)).toBe(false);
    });

    it("a refused fire alone (nothing left to fire) does not bring the round back", async () => {
        expect(refusedAny(await submit((id) => (id === "send:s1" ? { status: "refused", error: "z" } : { status: "ok" })), kept)).toBe(false);
    });
});
