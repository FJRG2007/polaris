// @vitest-environment jsdom
/**
 * A round is never left behind in the device's queue, and never refused because
 * another device opened the table first.
 */

import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const server = vi.hoisted(() => ({
    mark: vi.fn(),
    add: vi.fn(async (_payload: unknown) => ({ ok: true })),
    open: vi.fn(async () => ({ ok: true, id: "theirs" }))
}));

vi.mock("@polaris-app/hospitality/src/actions/till", () => ({
    markLinesAction: server.mark,
    moveCashAction: vi.fn(),
    payAction: vi.fn(),
    refundAction: vi.fn(),
    reopenOrderAction: vi.fn()
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({
    addLinesAction: server.add,
    openOrderAction: server.open,
    buffetRoundAction: vi.fn(),
    sendLinesAction: vi.fn(async () => ({ ok: true })),
    setOrderNoteAction: vi.fn()
}));
vi.mock("@polaris-app/hospitality/src/actions/kitchen", () => ({ serveLinesAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/actions/clock", () => ({ clockAction: vi.fn(), clockTagAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/actions/delivery", () => ({ moveDeliveryAction: vi.fn(), setDeliveryDriverAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ reportReach: vi.fn(), reportWaiting: vi.fn() }));

const { useOfflineQueue } = await import("@polaris-app/hospitality/src/screens/offline");

describe("hospitality offline queue on the screen", () => {
    const hook = () => renderHook(() => useOfflineQueue(vi.fn(), vi.fn())).result;

    it("sends a round added while an earlier write is still on its way", async () => {
        let release!: (answer: { ok: boolean }) => void;
        server.mark.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
        const queue = hook();
        let first!: Promise<unknown>;
        let second!: Promise<{ left: number }>;
        await act(async () => {
            first = queue.current.submit([{ id: "mark:1", kind: "mark", payload: {} }]);
        });
        await act(async () => {
            second = queue.current.submit([{ id: "add:1", kind: "add", payload: { orderId: "o" } }]);
        });
        await act(async () => {
            release({ ok: true });
            await first;
            await second;
        });
        expect(server.add).toHaveBeenCalledWith({ orderId: "o", offlineAt: expect.any(Number) });
    });

    it("adds its lines to the check another device opened at that table", async () => {
        server.add.mockClear();
        const queue = hook();
        await act(async () => {
            await queue.current.submit([
                { id: "open:mine", kind: "open", payload: { id: "mine", tableId: "t" } },
                { id: "add:2", kind: "add", payload: { orderId: "mine", lines: [] } }
            ]);
        });
        expect(server.add).toHaveBeenCalledWith({ orderId: "theirs", lines: [], offlineAt: expect.any(Number) });
    });
});
