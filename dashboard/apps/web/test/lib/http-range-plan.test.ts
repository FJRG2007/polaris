import { describe, expect, it } from "vitest";
import { planRead, validatorsOf } from "@/lib/http-range";

const current = validatorsOf(1000n, new Date("2026-12-01T10:00:00.000Z"));

describe("planRead", () => {
    it("reads the whole file without a range, and an empty file whole", () => {
        expect(planRead(null, null, 1000, current)).toEqual({ kind: "whole" });
        expect(planRead("bytes=0-", null, 0, current)).toEqual({ kind: "whole" });
    });

    it("reads suffix, open ended and clamped ranges", () => {
        expect(planRead("bytes=-100", null, 1000, current)).toEqual({
            kind: "partial",
            range: { from: 900, to: 999 }
        });
        expect(planRead("bytes=500-", null, 1000, current)).toEqual({
            kind: "partial",
            range: { from: 500, to: 999 }
        });
        expect(planRead("bytes=0-5000", null, 1000, current)).toEqual({
            kind: "partial",
            range: { from: 0, to: 999 }
        });
    });

    it("refuses a start past the end", () => {
        expect(planRead("bytes=1000-", null, 1000, current)).toEqual({ kind: "unsatisfiable" });
    });

    it("ignores the range when If-Range no longer matches", () => {
        expect(planRead("bytes=5-9", '"stale"', 1000, current)).toEqual({ kind: "whole" });
        expect(planRead("bytes=5-9", current.etag, 1000, current).kind).toBe("partial");
    });

    it("gives a new validator when the size or time changes", () => {
        const later = validatorsOf(1000n, new Date("2026-12-02T10:00:00.000Z"));
        expect(later.etag).not.toBe(current.etag);
        expect(validatorsOf(1001n, new Date("2026-12-01T10:00:00.000Z")).etag).not.toBe(
            current.etag
        );
    });
});
