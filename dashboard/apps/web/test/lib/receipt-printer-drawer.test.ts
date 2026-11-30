/**
 * Opening a cash drawer with nothing printed: the bytes queued for the printer
 * are the reset, the code page and the `ESC p` pulse, with no paper fed or
 * cut, under the caller's key; a printer that is gone, or a full queue, is an
 * answer rather than a throw.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    printer: { paper: "80", columns: null, codepage: "cp858", codepageNumber: null, impact: false } as Record<string, unknown> | null,
    enqueue: vi.fn(async (..._args: unknown[]) => ({ id: "job-1", created: true }))
}));

vi.mock("@polaris/db", () => ({ prisma: { receiptPrinter: { findUnique: vi.fn(async () => state.printer) } } }));
vi.mock("@/lib/receipt-print/print-queue", () => ({
    enqueue: state.enqueue,
    QueueFullError: class QueueFullError extends Error {}
}));

const printers = await import("@/lib/receipt-print/printers");
const queue = await import("@/lib/receipt-print/print-queue");

describe("openDrawer", () => {
    beforeEach(() => {
        state.printer = { paper: "80", columns: null, codepage: "cp858", codepageNumber: null, impact: false };
        state.enqueue.mockClear();
    });

    it("queues the drawer pulse and nothing else, under the caller's key", async () => {
        await expect(printers.openDrawer("p1", "drawer:abc")).resolves.toEqual({ ok: true, jobId: "job-1", created: true });
        const [printer, key, bytes] = state.enqueue.mock.calls[0] as [string, string, Uint8Array];
        expect(printer).toBe("p1");
        expect(key).toBe("drawer:abc");
        const sent = [...bytes];
        // ESC @, ESC t <page>, then ESC p 0 50 50.
        expect(sent.slice(0, 2)).toEqual([0x1b, 0x40]);
        expect(sent.slice(-5)).toEqual([0x1b, 0x70, 0, 50, 50]);
        expect(sent).toHaveLength(10);
        // No cut (GS V) and no feed (ESC d): not a sheet of paper wasted.
        expect(sent.includes(0x1d)).toBe(false);
    });

    it("answers missing for a printer that is gone", async () => {
        state.printer = null;
        await expect(printers.openDrawer("p1", "drawer:abc")).resolves.toEqual({ ok: false, reason: "missing" });
        expect(state.enqueue).not.toHaveBeenCalled();
    });

    it("answers busy when the printer's queue is full", async () => {
        state.enqueue.mockRejectedValueOnce(new queue.QueueFullError());
        await expect(printers.openDrawer("p1", "drawer:abc")).resolves.toEqual({ ok: false, reason: "busy" });
    });
});
