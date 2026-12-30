/**
 * Two passes that read the same due check probe and count it once: the second
 * finds `nextRunAt` already moved and leaves the check alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const due = new Date("2026-03-10T12:00:00Z");
const state = vi.hoisted(() => ({ nextRunAt: new Date(0) }));
const prisma = vi.hoisted(() => ({
    statusCheck: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    statusSample: { create: vi.fn() },
    statusDay: { upsert: vi.fn() },
    monitorOutage: { create: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn()
}));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("../../src/lib/monitors/alerts", () => ({
    tellMonitor: vi.fn(),
    tellCertExpiring: vi.fn()
}));
vi.mock("../../src/lib/monitors/probe", () => ({
    probe: vi.fn(async () => ({ kind: "http", ok: true, latencyMs: 5, status: 200, body: "" }))
}));

import { runDueChecks } from "../../src/lib/monitors/runner";
import { tellMonitor } from "../../src/lib/monitors/alerts";

const row = {
    id: "c1",
    kind: "http",
    target: "https://example.test",
    port: null,
    expectStatus: 200,
    keyword: "",
    dnsType: null,
    dnsExpect: "",
    intervalSec: 60,
    timeoutMs: 5000,
    nextRunAt: due
};

beforeEach(() => {
    vi.clearAllMocks();
    state.nextRunAt = due;
    prisma.statusCheck.findMany.mockResolvedValue([row]);
    prisma.statusCheck.updateMany.mockImplementation(
        async ({ where, data }: { where: { nextRunAt: Date }; data: { nextRunAt: Date } }) => {
            if (where.nextRunAt.getTime() !== state.nextRunAt.getTime()) return { count: 0 };
            state.nextRunAt = data.nextRunAt;
            return { count: 1 };
        }
    );
    prisma.$transaction.mockResolvedValue([]);
});

describe("runDueChecks", () => {
    it("records a check read by two overlapping passes once", async () => {
        await Promise.all([runDueChecks(due), runDueChecks(due)]);

        expect(prisma.statusCheck.updateMany).toHaveBeenCalledTimes(2);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it("records nothing for a check another pass already took", async () => {
        state.nextRunAt = new Date(due.getTime() + 60_000);

        await runDueChecks(due);

        expect(prisma.$transaction).not.toHaveBeenCalled();
    });
});

describe("the downtime record", () => {
    it("opens an outage at the threshold, dated from the first failure", async () => {
        const since = new Date(due.getTime() - 60_000);
        prisma.statusCheck.findMany.mockResolvedValue([
            { ...row, expectStatus: 500, failAfter: 2, failStreak: 1, failingSince: since }
        ]);

        await runDueChecks(due);

        expect(prisma.monitorOutage.create).toHaveBeenCalledWith({
            data: { checkId: "c1", startedAt: since, error: "status" }
        });
        expect(tellMonitor).toHaveBeenCalledWith(expect.anything(), "down", "status");
    });

    it("says nothing about one blip", async () => {
        prisma.statusCheck.findMany.mockResolvedValue([{ ...row, expectStatus: 500 }]);

        await runDueChecks(due);

        expect(prisma.monitorOutage.create).not.toHaveBeenCalled();
        expect(tellMonitor).not.toHaveBeenCalled();
    });

    it("closes it and says so on the next good run", async () => {
        prisma.statusCheck.findMany.mockResolvedValue([
            { ...row, failStreak: 3, alertedDownAt: due, outages: [{ id: "o1" }] }
        ]);

        await runDueChecks(due);

        expect(prisma.monitorOutage.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { checkId: "c1", endedAt: null } })
        );
        expect(tellMonitor).toHaveBeenCalledWith(expect.anything(), "up", null);
    });
});
