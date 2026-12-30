/** Metrics: input bounds, bucketing and the drawn line. */

import { describe, expect, it } from "vitest";
import {
    bucketOf,
    metricInput,
    pointInput,
    polyline,
    stepMs,
    PERIOD_MS,
    CHART_POINTS
} from "@polaris-app/status-pages/src/model/metrics";

describe("metrics", () => {
    it("takes finite values from the kept window only", () => {
        expect(pointInput.safeParse({ value: 1.5 }).success).toBe(true);
        expect(pointInput.safeParse({ value: Infinity }).success).toBe(false);
        expect(pointInput.safeParse({ value: 1, at: "2999-01-01" }).success).toBe(false);
        expect(pointInput.safeParse({ value: 1, at: "2000-01-01" }).success).toBe(false);
        expect(
            metricInput.safeParse({ pageId: "x", name: "Requests", decimals: 9 }).success
        ).toBe(false);
    });

    it("buckets points and never draws more than the chart holds", () => {
        expect(bucketOf(new Date("2026-03-10T12:07:30Z")).toISOString()).toBe(
            "2026-03-10T12:05:00.000Z"
        );
        expect(PERIOD_MS.quarter / stepMs("quarter")).toBeLessThanOrEqual(CHART_POINTS);
    });

    it("places the line across the box with zero at the foot", () => {
        const points = [
            { at: new Date(0).toISOString(), value: 0 },
            { at: new Date(1000).toISOString(), value: 10 }
        ];
        expect(polyline(points, 0, 1000, 100, 50)).toBe("0.0,50.0 100.0,0.0");
    });
});
