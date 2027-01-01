/**
 * A job's pings: what each writes into the run history.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusCheck: { findUnique: vi.fn(), updateMany: vi.fn() },
    statusRun: {
        create: vi.fn(),
        createMany: vi.fn(),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
        findMany: vi.fn()
    }
}));
vi.mock("@polaris/db", () => ({ prisma }));

import { recordPing } from "../../src/lib/monitors/checkin-runs";

const TOKEN = "a".repeat(43);
const now = new Date("2026-03-10T03:04:00Z");
const check = {
    id: "c1",
    kind: "push",
    enabled: true,
    cron: "0 3 * * *",
    timeZone: "UTC",
    intervalSec: 300,
    graceSec: 600,
    armedAt: new Date("2026-03-10T00:00:00Z"),
    beatDown: false,
    lastBeatAt: null,
    lastStatus: null,
    runStartedAt: null as Date | null,
    missedFor: null as Date | null
};

beforeEach(() => {
    vi.clearAllMocks();
    prisma.statusCheck.findUnique.mockResolvedValue(check);
    prisma.statusCheck.updateMany.mockResolvedValue({ count: 1 });
    prisma.statusRun.updateMany.mockResolvedValue({ count: 1 });
});

describe("recordPing", () => {
    it("opens a run on start and closes it with its duration", async () => {
        await recordPing(TOKEN, "start", now);
        expect(prisma.statusRun.create).toHaveBeenCalledWith({
            data: { checkId: "c1", at: now, outcome: "running", late: false }
        });

        prisma.statusRun.create.mockClear();
        prisma.statusCheck.findUnique.mockResolvedValue({ ...check, runStartedAt: now });
        await recordPing(TOKEN, "fail", new Date(now.getTime() + 42_000));
        expect(prisma.statusRun.updateMany).toHaveBeenLastCalledWith({
            where: { checkId: "c1", at: now },
            data: { outcome: "failed", durationMs: 42_000 }
        });
        expect(prisma.statusRun.create).not.toHaveBeenCalled();
    });

    it("replaces the missed entry with a late run", async () => {
        const missedFor = new Date("2026-03-10T03:00:00Z");
        const late = new Date("2026-03-10T05:00:00Z");
        prisma.statusCheck.findUnique.mockResolvedValue({ ...check, missedFor });
        await recordPing(TOKEN, "ok", late);
        expect(prisma.statusRun.deleteMany).toHaveBeenCalledWith({
            where: { checkId: "c1", outcome: "missed", at: missedFor }
        });
        expect(prisma.statusRun.create).toHaveBeenCalledWith({
            data: { checkId: "c1", at: late, outcome: "ok", late: true }
        });
    });

    it("writes nothing for a second ping that lost the race", async () => {
        prisma.statusCheck.updateMany.mockResolvedValue({ count: 0 });
        expect(await recordPing(TOKEN, "ok", now)).toBe(true);
        expect(prisma.statusRun.create).not.toHaveBeenCalled();
    });

    it("answers no for a token nothing holds", async () => {
        prisma.statusCheck.findUnique.mockResolvedValue(null);
        expect(await recordPing(TOKEN, "ok", now)).toBe(false);
        expect(await recordPing("short", "ok", now)).toBe(false);
    });
});
