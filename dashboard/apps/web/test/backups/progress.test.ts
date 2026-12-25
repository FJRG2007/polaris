/**
 * What a run reports about itself: the time left from bytes done against bytes
 * expected, the steps kept on the job, and the plain sentence for a failure.
 */

import { describe, expect, it } from "vitest";
import { failureKind } from "@/lib/backups/failure-words";
import {
    estimateRemainingMs,
    expectedWork,
    MAX_STEPS,
    parseProgress,
    runningFraction,
    viewProgress,
    withStep
} from "@/lib/backups/progress";

describe("estimateRemainingMs", () => {
    it("extrapolates the rate so far over what is left", () => {
        // 100 of 400 in 60 s: 300 more at the same rate takes 180 s.
        expect(estimateRemainingMs(60_000, 100, 400)).toBe(180_000);
        expect(estimateRemainingMs(10_000, 50, 100)).toBe(10_000);
    });

    it("promises nothing without a total, a rate, or time to have one", () => {
        expect(estimateRemainingMs(60_000, 100, null)).toBeNull();
        expect(estimateRemainingMs(60_000, 0, 400)).toBeNull();
        expect(estimateRemainingMs(1_000, 100, 400)).toBeNull();
        expect(estimateRemainingMs(60_000, 100, 0)).toBeNull();
    });

    it("gives no time once the run has passed what it was expected to weigh", () => {
        expect(estimateRemainingMs(60_000, 400, 400)).toBeNull();
        expect(estimateRemainingMs(60_000, 500, 400)).toBeNull();
    });
});

describe("runningFraction and viewProgress", () => {
    const base = { doneBytes: 200, totalBytes: 400, steps: [], updatedAt: 0 };

    it("keeps a running bar short of full", () => {
        expect(runningFraction(200, 400)).toBe(0.5);
        expect(runningFraction(999, 400)).toBe(0.99);
        expect(runningFraction(5, null)).toBeNull();
    });

    it("draws a running job with its time left", () => {
        const view = viewProgress(base, { status: "running", startedAt: 0 }, 40_000);
        expect(view.fraction).toBe(0.5);
        expect(view.remainingMs).toBe(40_000);
        expect(view.overdue).toBe(false);
    });

    it("says overdue, not done, when it outgrows the size it was told to expect", () => {
        const view = viewProgress(
            { ...base, doneBytes: 450 },
            { status: "running", startedAt: 0 },
            40_000
        );
        expect(view).toMatchObject({ fraction: 0.99, remainingMs: null, overdue: true });
    });

    it("draws a finished job full and a failed one where it stopped", () => {
        expect(viewProgress(base, { status: "succeeded", startedAt: 0 }, 1)).toMatchObject({
            fraction: 1,
            remainingMs: 0
        });
        expect(viewProgress(base, { status: "failed", startedAt: 0 }, 1)).toMatchObject({
            fraction: 0.5,
            remainingMs: null
        });
    });
});

describe("expectedWork", () => {
    it("counts reading, sealing and one copy per remote destination", () => {
        expect(expectedWork(100, 2)).toBe(400);
        expect(expectedWork(null, 2)).toBeNull();
        expect(expectedWork(0, 1)).toBeNull();
    });
});

describe("stored progress", () => {
    it("reads back what was written and nothing else", () => {
        const steps = withStep([], "started", 5);
        const raw = JSON.stringify({ doneBytes: 3, totalBytes: 9, steps, updatedAt: 7 });
        expect(parseProgress(raw)).toEqual({ doneBytes: 3, totalBytes: 9, steps, updatedAt: 7 });
        expect(parseProgress(null)).toBeNull();
        expect(parseProgress("not json")).toBeNull();
        expect(parseProgress("[1]")).toBeNull();
    });

    it("keeps only the newest steps", () => {
        let steps = withStep([], "started", 0);
        for (let at = 1; at < MAX_STEPS + 10; at++)
            steps = withStep(steps, "copying", at, { destination: "NAS" });
        expect(steps).toHaveLength(MAX_STEPS);
        expect(steps[steps.length - 1]?.at).toBe(MAX_STEPS + 9);
    });
});

describe("failureKind", () => {
    it("puts a raw error in the plain sentence that fits it", () => {
        expect(failureKind("ENOSPC: no space left on device")).toBe("disk");
        expect(failureKind("Invalid string length")).toBe("memory");
        expect(failureKind("connect ECONNREFUSED 10.0.0.2:445")).toBe("network");
        expect(failureKind("NAS: 403 Forbidden")).toBe("denied");
        expect(failureKind("Stopped before it finished")).toBe("stopped");
        expect(failureKind("something odd")).toBe("other");
        expect(failureKind(null)).toBe("other");
    });

    it("says a source's trouble as the source's, not a destination's", () => {
        const reading = [
            { code: "started" as const },
            { code: "reading" as const },
            { code: "failed" as const }
        ];
        const copying = [
            { code: "sealed" as const },
            { code: "copyFailed" as const },
            { code: "pruning" as const },
            { code: "failed" as const }
        ];
        expect(failureKind("connect ECONNREFUSED 10.0.0.2:5432", reading)).toBe("networkSource");
        expect(
            failureKind("EACCES: permission denied, open '/stage/x'", [
                { code: "sealing" },
                { code: "failed" }
            ])
        ).toBe("deniedSource");
        expect(failureKind("connect ECONNREFUSED 10.0.0.2:445", copying)).toBe("network");
        expect(failureKind("NAS: 403 Forbidden", copying)).toBe("denied");
        expect(failureKind("ENOSPC: no space left on device", reading)).toBe("disk");
    });

    it("does not read a number inside a size as a refusal", () => {
        expect(failureKind("wrote 14031 bytes then stopped")).toBe("other");
    });
});
