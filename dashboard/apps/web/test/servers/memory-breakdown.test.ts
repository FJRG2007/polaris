/**
 * Where a server's memory went: ARC above its floor counts as available, the
 * parts of what is used add up to it, and the probe's own lines are read the
 * same way.
 */

import { describe, expect, it } from "vitest";
import { parseProbe } from "../../src/lib/server-probe";
import { memoryBreakdown, memoryUsed, USED_PARTS } from "../../src/lib/memory-breakdown";

const GB = 1024 ** 3;
const machine = {
    MemTotal: 24 * GB,
    MemAvailable: 9 * GB,
    MemFree: 8 * GB,
    Cached: 2 * GB,
    Buffers: 0,
    SReclaimable: 0,
    SUnreclaim: GB,
    Shmem: GB,
    AnonPages: 5 * GB,
    KernelStack: 0,
    PageTables: 0,
    HugePages_Total: 0,
    Hugepagesize: 2 * 1024 * 1024,
    arcSize: 7 * GB,
    arcMin: GB,
    vmRss: 4 * GB
};

describe("memory breakdown", () => {
    it("counts the ARC above its floor as available", () => {
        expect(memoryUsed(machine)).toBe(9 * GB);
        expect(memoryUsed({ ...machine, arcSize: null, arcMin: null })).toBe(15 * GB);
    });

    it("explains the used figure with parts that add up to it", () => {
        const { used, reclaimable } = memoryBreakdown(machine)!;
        expect(used).toEqual({ processes: GB, vms: 4 * GB, shared: GB, kernel: GB, arc: GB, other: GB });
        expect(USED_PARTS.reduce((sum, part) => sum + (used[part] ?? 0), 0)).toBe(memoryUsed(machine));
        expect(reclaimable).toEqual({ cache: GB, arcCache: 6 * GB, free: 8 * GB });
    });

    it("says nothing off Linux", () => {
        expect(memoryBreakdown({ MemTotal: GB, MemAvailable: GB / 2 })).toBeNull();
    });

    it("reads the probe's lines", () => {
        const report = parseProbe(
            [
                `mem_MemTotal=${24 * GB}`,
                `mem_MemAvailable=${9 * GB}`,
                `mem_AnonPages=${5 * GB}`,
                `arc_size=${7 * GB}`,
                `arc_c_min=${GB}`,
                `vm_rss=${4 * GB}`
            ].join("\n")
        );
        expect(report.memoryUsedBytes).toBe(9 * GB);
        expect(report.memory?.used.vms).toBe(4 * GB);
        expect(report.memory?.reclaimable.arcCache).toBe(6 * GB);
    });
});
