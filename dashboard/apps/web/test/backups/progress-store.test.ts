/**
 * The reporter writes a run's progress onto its job: steps at once, bytes at
 * most every second and a half, and a failed write never fails the run.
 */

import { parseProgress } from "@/lib/backups/progress";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    update: vi.fn(),
    findFirst: vi.fn()
}));
vi.mock("@polaris/db", () => ({
    prisma: { backupJob: { update: db.update, findFirst: db.findFirst } }
}));

const { previousSize, reporterFor } = await import("@/lib/backups/progress-store");

const written = (): ReturnType<typeof parseProgress>[] =>
    db.update.mock.calls.map((call) =>
        parseProgress((call[0] as { data: { progress: string } }).data.progress)
    );

beforeEach(() => {
    vi.useFakeTimers();
    db.update.mockReset().mockResolvedValue({ id: "job" });
    db.findFirst.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("reporterFor", () => {
    it("writes a step at once and bytes no more than once per interval", async () => {
        const reporter = reporterFor("job", 1_000);
        reporter.step("started");
        for (let bytes = 1; bytes <= 100; bytes++) reporter.bytes(bytes);
        await vi.advanceTimersByTimeAsync(1_600);
        await vi.advanceTimersByTimeAsync(1_600);

        const seen = written();
        expect(seen.length).toBe(2);
        expect(seen[0]?.steps.map((step) => step.code)).toEqual(["started"]);
        expect(seen[1]).toMatchObject({ doneBytes: 100, totalBytes: 1_000 });
    });

    it("adds up the stages that are over to the one in progress", async () => {
        const reporter = reporterFor("job", null);
        reporter.endStage(400);
        reporter.bytes(50);
        reporter.total(1_200);
        await reporter.flush();
        expect(written().at(-1)).toMatchObject({ doneBytes: 450, totalBytes: 1_200 });
    });

    it("drops a failed write instead of failing the run", async () => {
        db.update.mockRejectedValue(new Error("connection lost"));
        const reporter = reporterFor("job", null);
        reporter.step("started");
        await expect(reporter.flush()).resolves.toBeUndefined();
    });
});

describe("previousSize", () => {
    it("is what the last successful run weighed, or nothing", async () => {
        db.findFirst.mockResolvedValueOnce({ bytes: 410_000_000n });
        expect(await previousSize("resource")).toBe(410_000_000);
        expect(db.findFirst.mock.calls[0]?.[0]).toMatchObject({
            where: { resourceId: "resource", type: "backup", status: "succeeded" }
        });
        db.findFirst.mockResolvedValueOnce(null);
        expect(await previousSize("resource")).toBeNull();
    });
});
