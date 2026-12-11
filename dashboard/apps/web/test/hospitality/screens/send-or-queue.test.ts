/**
 * A refund or reopen sent from the till: done when the server answers,
 * refused when it says no, and queued with the moment it was taken when no
 * answer comes back - never with the manager's PIN in what is stored.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const reach = vi.hoisted(() => vi.fn());

vi.mock("@polaris-app/hospitality/src/actions/till", () => ({
    markLinesAction: vi.fn(),
    moveCashAction: vi.fn(),
    payAction: vi.fn(),
    refundAction: vi.fn(),
    reopenOrderAction: vi.fn()
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ addLinesAction: vi.fn(), openOrderAction: vi.fn(), sendLinesAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ reportReach: reach, reportWaiting: vi.fn() }));

const { sendOrQueue } = await import("@polaris-app/hospitality/src/screens/offline");

const op = { id: "r1", kind: "refund" as const, payload: { id: "r1", orderId: "o1", amount: 400, reason: "Cold" } };

function queue() {
    return { waiting: 0, submit: vi.fn(async () => undefined) } as unknown as Parameters<typeof sendOrQueue>[0] & { submit: ReturnType<typeof vi.fn> };
}

describe("sendOrQueue", () => {
    beforeEach(() => reach.mockClear());

    it("is done when the server answers yes, with the PIN sent along", async () => {
        const q = queue();
        const send = vi.fn(async () => ({ ok: true }));
        await expect(sendOrQueue(q, op, "1234", send)).resolves.toBe("done");
        expect(send).toHaveBeenCalledWith({ ...op.payload, pin: "1234" });
        expect(q.submit).not.toHaveBeenCalled();
        expect(reach).toHaveBeenCalledWith(true);
    });

    it("throws the server's refusal and queues nothing", async () => {
        const q = queue();
        await expect(sendOrQueue(q, op, "1234", async () => ({ ok: false, error: "Wrong PIN" }))).rejects.toThrow("Wrong PIN");
        expect(q.submit).not.toHaveBeenCalled();
    });

    it("queues the step with when it was taken and without the PIN when no answer comes", async () => {
        const q = queue();
        const before = Date.now();
        await expect(sendOrQueue(q, op, "1234", async () => Promise.reject(new TypeError("fetch failed")))).resolves.toBe("queued");
        expect(reach).toHaveBeenCalledWith(false);
        const [[ops]] = q.submit.mock.calls as unknown as [[Array<{ id: string; kind: string; payload: Record<string, unknown> }>]];
        expect(ops).toHaveLength(1);
        expect(ops[0]).toMatchObject({ id: "r1", kind: "refund" });
        expect(ops[0]!.payload.offlineAt).toBeGreaterThanOrEqual(before);
        // Quoted, so a timestamp whose digits happen to include 1234 is not mistaken for the PIN.
        expect(JSON.stringify(ops)).not.toContain('"1234"');
        expect(ops[0]!.payload).not.toHaveProperty("pin");
    });
});
