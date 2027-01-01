/** Comparing a release with the time before it. */

import * as impact from "@/lib/deploy/impact";
import { describe, expect, it } from "vitest";

const MINUTE = 60_000;
const LIVE = 1_000 * MINUTE;
const release = { startedAt: LIVE - 4 * MINUTE, liveAt: LIVE };

/** One request every `gap` ms across a window; every `failsEach`th one fails. */
function traffic(window: impact.ImpactWindow, gap: number, failsEach = 0, durationMs = 50): impact.ImpactRequest[] {
    const made: impact.ImpactRequest[] = [];
    for (let at = window.from, n = 1; at < window.to; at += gap, n += 1)
        made.push({ at, status: failsEach && n % failsEach === 0 ? 502 : 200, durationMs });
    return made;
}

describe("the time compared", () => {
    it("waits until the release has run for five minutes", () => {
        expect(impact.impactWindows(release, LIVE + 4 * MINUTE)).toBeNull();
        expect(impact.impactWindows(release, LIVE + 5 * MINUTE)).not.toBeNull();
    });

    it("leaves out the deploy itself, and takes as long before as after", () => {
        expect(impact.impactWindows(release, LIVE + 10 * MINUTE)).toEqual({
            before: { from: LIVE - 14 * MINUTE, to: LIVE - 4 * MINUTE },
            after: { from: LIVE, to: LIVE + 10 * MINUTE }
        });
    });

    it("stops at an hour, and where a later release took over", () => {
        expect(impact.impactWindows(release, LIVE + 999 * MINUTE)?.after.to).toBe(LIVE + 60 * MINUTE);
        expect(
            impact.impactWindows({ ...release, replacedAt: LIVE + 20 * MINUTE }, LIVE + 999 * MINUTE)?.after.to
        ).toBe(LIVE + 20 * MINUTE);
    });
});

describe("what changed", () => {
    const { before, after } = impact.impactWindows(release, LIVE + 30 * MINUTE)!;
    const side = (window: impact.ImpactWindow, requests: impact.ImpactRequest[], readings: impact.ImpactReading[] = []) =>
        impact.impactSide(window, requests, readings, before.from);

    it("measures each side by its own requests only", () => {
        const all = [...traffic(before, 10_000), ...traffic(after, 5_000, 10)];
        expect(side(before, all)).toMatchObject({ requests: 180, perMinute: 6, errorRate: 0, p95Ms: 50 });
        expect(side(after, all)).toMatchObject({ requests: 360, perMinute: 12, errorRate: 10, failures: 36 });
    });

    it("says nothing about a time the log no longer holds", () => {
        const cut = impact.impactSide(before, traffic(after, 5_000), [], after.from);
        expect(cut).toMatchObject({ requests: null, errorRate: null, p95Ms: null });
        expect(impact.impactSide(after, [], [], null).requests).toBeNull();
    });

    it("points out more errors and slower answers", () => {
        const was = side(before, traffic(before, 10_000));
        expect(impact.impactConcerns(was, side(after, traffic(after, 10_000, 10)))).toEqual(["errors"]);
        expect(impact.impactConcerns(was, side(after, traffic(after, 10_000, 0, 400)))).toEqual(["slower"]);
        expect(impact.impactConcerns(was, side(after, traffic(after, 10_000)))).toEqual([]);
    });

    it("does not blame a release for errors that were already there, nor for one bad answer", () => {
        const failing = side(before, traffic(before, 10_000, 10));
        expect(impact.impactConcerns(failing, side(after, traffic(after, 10_000, 9)))).toEqual([]);
        const quiet = side(before, traffic(before, 10 * MINUTE));
        expect(impact.impactConcerns(quiet, side(after, traffic(after, 10 * MINUTE, 1)))).toEqual([]);
    });

    it("points out memory and CPU that grew by half, not small moves", () => {
        const use = (cpuPercent: number, megabytes: number, at: number) => [{ at, cpuPercent, memoryBytes: megabytes * 1024 * 1024 }];
        const was = side(before, [], use(20, 200, before.from));
        expect(impact.impactConcerns(was, side(after, [], use(40, 400, after.from)))).toEqual(["memory", "cpu"]);
        expect(impact.impactConcerns(was, side(after, [], use(25, 240, after.from)))).toEqual([]);
        const tiny = side(before, [], use(0.1, 10, before.from));
        expect(impact.impactConcerns(tiny, side(after, [], use(2, 30, after.from)))).toEqual([]);
    });
});
