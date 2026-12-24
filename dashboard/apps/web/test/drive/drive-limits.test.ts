/**
 * Drive limits: which level decides each limit, how several overrides of one
 * level combine, and how much one upload may carry. And the defaults: with
 * nothing set, Drive caps nothing it did not cap before.
 */

import * as limits from "@/lib/drive/limits";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;

describe("defaults", () => {
    it("cap nothing new on an install where nobody set anything", () => {
        const resolved = limits.resolveDriveLimits({}, {});
        expect(resolved.limits).toEqual({
            storageBytes: null,
            maxFileBytes: null,
            transferBytes: limits.DEFAULT_TRANSFER_BYTES
        });
        // Quick send's cap before it was a setting.
        expect(limits.DEFAULT_TRANSFER_BYTES).toBe(2 * GB);
        expect(Object.values(resolved.sources)).toEqual(["default", "default", "default"]);
    });

    it("let an upload of any size through when nothing is set", () => {
        const allowance = limits.uploadAllowance(
            limits.resolveDriveLimits({}, {}).limits,
            10 ** 15
        );
        expect(allowance).toEqual({ maxBytes: null, reason: null });
        expect(limits.refusesUpfront(allowance, 10 ** 15)).toBe(false);
    });

    it("read a malformed stored value as nothing set rather than as a cap", () => {
        expect(limits.parseLayer("{not json")).toEqual({});
        expect(limits.parseLayer(JSON.stringify({ storageBytes: -5 }))).toEqual({});
        expect(limits.parseLayer(JSON.stringify({ storageBytes: 5, extra: 1 }))).toEqual({});
        expect(limits.parseLayer(null)).toEqual({});
    });

    it("take the instance's own defaults over the code's, key by key", () => {
        const resolved = limits.resolveDriveLimits({ storageBytes: 50 * GB }, {});
        expect(resolved.limits.storageBytes).toBe(50 * GB);
        expect(resolved.limits.transferBytes).toBe(2 * GB);
    });
});

describe("precedence", () => {
    const defaults = { storageBytes: 10 * GB, maxFileBytes: 1 * GB };

    it("goes user, then group, then role, then organization, then default", () => {
        const levels = {
            user: [{ storageBytes: 1 * GB }],
            group: [{ storageBytes: 2 * GB, maxFileBytes: 2 * GB }],
            role: [{ storageBytes: 3 * GB, maxFileBytes: 3 * GB, transferBytes: 3 * GB }],
            org: [{ storageBytes: 4 * GB, maxFileBytes: 4 * GB, transferBytes: 4 * GB }]
        };
        const resolved = limits.resolveDriveLimits(defaults, levels);
        expect(resolved.limits).toEqual({
            storageBytes: 1 * GB,
            maxFileBytes: 2 * GB,
            transferBytes: 3 * GB
        });
        expect(resolved.sources).toEqual({
            storageBytes: "user",
            maxFileBytes: "group",
            transferBytes: "role"
        });
        expect(limits.resolveDriveLimits(defaults, { org: levels.org }).sources.storageBytes).toBe(
            "org"
        );
    });

    it("treats Unlimited as a choice that wins its level, not as unset", () => {
        const resolved = limits.resolveDriveLimits(defaults, {
            user: [{ storageBytes: null }],
            group: [{ storageBytes: 1 * GB }]
        });
        expect(resolved.limits.storageBytes).toBeNull();
        expect(resolved.sources.storageBytes).toBe("user");
    });

    it("a stricter user override still beats a generous group", () => {
        const resolved = limits.resolveDriveLimits(defaults, {
            user: [{ maxFileBytes: 100 }],
            group: [{ maxFileBytes: null }]
        });
        expect(resolved.limits.maxFileBytes).toBe(100);
    });

    it("takes the most generous of several overrides at one level", () => {
        expect(limits.mergeLevel([{ storageBytes: 1 * GB }, { storageBytes: 5 * GB }, {}])).toEqual(
            {
                storageBytes: 5 * GB
            }
        );
        expect(limits.mergeLevel([{ storageBytes: 1 * GB }, { storageBytes: null }])).toEqual({
            storageBytes: null
        });
        expect(limits.mergeLevel([{}, {}])).toEqual({});
    });
});

describe("how much one upload may carry", () => {
    it("is held to the smaller of the file cap and the room left", () => {
        expect(limits.uploadAllowance({ storageBytes: 100, maxFileBytes: 30 }, 50)).toEqual({
            maxBytes: 30,
            reason: "fileTooLarge"
        });
        expect(limits.uploadAllowance({ storageBytes: 100, maxFileBytes: 80 }, 50)).toEqual({
            maxBytes: 50,
            reason: "storageFull"
        });
    });

    it("counts what earlier parts of a resumed upload already wrote towards the file cap", () => {
        expect(
            limits.uploadAllowance({ storageBytes: null, maxFileBytes: 10 }, 0, {
                writtenBefore: 7
            })
        ).toEqual({
            maxBytes: 3,
            reason: "fileTooLarge"
        });
    });

    it("gives back what a replaced file counted for", () => {
        expect(
            limits.uploadAllowance({ storageBytes: 100, maxFileBytes: null }, 100, {
                replacing: 40
            })
        ).toEqual({
            maxBytes: 40,
            reason: "storageFull"
        });
    });

    it("refuses up front when nothing fits or the declared size is over", () => {
        expect(limits.refusesUpfront({ maxBytes: 0 }, null)).toBe(true);
        expect(limits.refusesUpfront({ maxBytes: -3 }, 1)).toBe(true);
        expect(limits.refusesUpfront({ maxBytes: 10 }, 11)).toBe(true);
        expect(limits.refusesUpfront({ maxBytes: 10 }, 10)).toBe(false);
        expect(limits.refusesUpfront({ maxBytes: 10 }, null)).toBe(false);
    });
});

describe("validation", () => {
    it("takes bytes, null for unlimited, and absent for inherit", () => {
        expect(
            limits.driveLimitLayerSchema.safeParse({ storageBytes: null, maxFileBytes: 5 }).success
        ).toBe(true);
        expect(limits.driveLimitLayerSchema.safeParse({}).success).toBe(true);
        expect(limits.driveLimitLayerSchema.safeParse({ storageBytes: 0 }).success).toBe(false);
        expect(limits.driveLimitLayerSchema.safeParse({ storageBytes: 1.5 }).success).toBe(false);
        expect(limits.driveLimitLayerSchema.safeParse({ storageBytes: 2 ** 51 }).success).toBe(
            false
        );
        expect(
            limits.driveLimitOverrideInputSchema.safeParse({
                scope: "team",
                subjectId: crypto.randomUUID(),
                limits: {}
            }).success
        ).toBe(false);
    });
});
