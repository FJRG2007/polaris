/**
 * When a rolling table's indexes are worth rebuilding: well past the rows they
 * index, and large enough for the space to matter.
 */

import { describe, expect, it } from "vitest";
import { indexesBloated } from "@/lib/db-index-bloat";

const MB = 1024 * 1024;

describe("indexesBloated", () => {
    it("rebuilds what lirio-0 had: 311 MB of indexes over a 64 MB table", () => {
        expect(indexesBloated({ tableBytes: 64 * MB, indexBytes: 311 * MB })).toBe(true);
    });

    it("leaves healthy indexes alone, as after the rebuild or on MetricSample", () => {
        expect(indexesBloated({ tableBytes: 64 * MB, indexBytes: 40 * MB })).toBe(false);
        expect(indexesBloated({ tableBytes: 105 * MB, indexBytes: 116 * MB })).toBe(false);
    });

    it("does not bother with small indexes, whatever the ratio", () => {
        expect(indexesBloated({ tableBytes: 1 * MB, indexBytes: 30 * MB })).toBe(false);
        expect(indexesBloated({ tableBytes: 0, indexBytes: 63 * MB })).toBe(false);
        expect(indexesBloated({ tableBytes: 0, indexBytes: 64 * MB })).toBe(true);
    });
});
