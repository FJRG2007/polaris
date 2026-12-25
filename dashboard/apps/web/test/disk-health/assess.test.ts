/**
 * Deciding that a disk is failing: each threshold, what is news, and when an
 * emergency copy is taken. Pure, so every rule is a case here.
 */

import { describe, expect, it } from "vitest";
import {
    GROWTH_WINDOW_MS,
    announcedFrom,
    assessDisks,
    copiedFor,
    isNews,
    kernelLineDevice,
    nextCounters,
    shouldBackupNow,
    withCounts,
    worstLevel
} from "@/lib/disk-health/assess";
import type { DiskHealthReport, DiskSmart } from "@/lib/disk-health/report";

const HEALTHY: DiskSmart = {
    passed: true,
    criticalWarning: 0,
    availableSpare: 100,
    availableSpareThreshold: 10,
    percentageUsed: 1,
    mediaErrors: 0,
    reallocated: null,
    pending: null,
    uncorrectable: null,
    temperatureC: 40
};

function report(
    smart: Partial<DiskSmart> | null,
    rest: Partial<DiskHealthReport> = {}
): DiskHealthReport {
    return {
        disks: [
            {
                device: "nvme0n1",
                kind: "nvme",
                model: "Test",
                sizeBytes: 1,
                smart: smart ? { ...HEALTHY, ...smart } : null
            }
        ],
        kernel: [],
        filesystems: [],
        readOnly: [],
        ...rest
    };
}

const codes = (r: DiskHealthReport) => assessDisks(r).map((f) => `${f.code}:${f.level}`);

describe("assessDisks", () => {
    it("is quiet for a healthy disk and for one that said nothing", () => {
        expect(assessDisks(report({}))).toEqual([]);
        expect(assessDisks(report(null))).toEqual([]);
    });

    it("fails a disk whose own verdict is failed", () => {
        expect(codes(report({ passed: false }))).toEqual(["smartFailed:critical"]);
    });

    it("fails any media error, however few", () => {
        expect(codes(report({ mediaErrors: 1 }))).toEqual(["mediaErrors:critical"]);
    });

    it("reads the critical warning bits apart", () => {
        expect(codes(report({ criticalWarning: 0b1 }))).toEqual(["spareLow:critical"]);
        expect(codes(report({ criticalWarning: 0b10 }))).toEqual(["hot:warning"]);
        expect(codes(report({ criticalWarning: 0b100 }))).toEqual(["nvmeCritical:critical"]);
        expect(codes(report({ criticalWarning: 0b1000 }))).toEqual(["nvmeCritical:critical"]);
    });

    it("fails spare capacity below the drive's own threshold, not at it", () => {
        expect(codes(report({ availableSpare: 10 }))).toEqual([]);
        expect(codes(report({ availableSpare: 9 }))).toEqual(["spareLow:critical"]);
    });

    it("warns at 90% wear and fails at 100%", () => {
        expect(codes(report({ percentageUsed: 89 }))).toEqual([]);
        expect(codes(report({ percentageUsed: 90 }))).toEqual(["wearHigh:warning"]);
        expect(codes(report({ percentageUsed: 100 }))).toEqual(["wornOut:critical"]);
        expect(codes(report({ percentageUsed: 140 }))).toEqual(["wornOut:critical"]);
    });

    it("fails pending and uncorrectable sectors, and warns on remapped ones", () => {
        expect(codes(report({ pending: 1 }))).toEqual(["badSectors:critical"]);
        expect(codes(report({ uncorrectable: 2 }))).toEqual(["badSectors:critical"]);
        expect(codes(report({ reallocated: 3 }))).toEqual(["remappedSectors:warning"]);
        expect(codes(report({ reallocated: 100 }))).toEqual(["remappedSectors:critical"]);
        expect(codes(report({ reallocated: 0, pending: 0 }))).toEqual([]);
    });

    it("fails on kernel read errors even when the disk answers SMART cleanly", () => {
        const found = assessDisks(
            report({}, { kernel: ["Buffer I/O error on dev dm-0", "critical medium error"] })
        );
        expect(found).toEqual([
            { code: "kernelErrors", level: "critical", subject: null, value: 2 }
        ]);
    });

    it("ignores kernel lines about loop images and optical drives", () => {
        const found = assessDisks(
            report(
                {},
                {
                    kernel: [
                        "I/O error, dev loop0, sector 0 op 0x0:(READ)",
                        "Buffer I/O error on dev sr0, logical block 0, async page read"
                    ]
                }
            )
        );
        expect(found).toEqual([]);
    });

    it("only warns on errors from a disk the machine no longer lists", () => {
        const found = assessDisks(
            report(
                {},
                { kernel: ["blk_update_request: I/O error, dev sdb, sector 8 op 0x0:(READ)"] }
            )
        );
        expect(found).toEqual([
            { code: "kernelErrors", level: "warning", subject: null, value: 1 }
        ]);
    });

    it("counts a partition's errors as its disk's", () => {
        const found = assessDisks(
            report({}, { kernel: ["I/O error, dev nvme0n1p2, sector 8 op 0x1:(WRITE)"] })
        );
        expect(found.map((f) => `${f.code}:${f.level}`)).toEqual(["kernelErrors:critical"]);
    });

    it("only warns on link resets", () => {
        const found = assessDisks(
            report(
                {},
                {
                    kernel: [
                        "ata1: hard resetting link",
                        "ata1.00: exception Emask 0x10 SAct 0x0 SErr 0x4050000 action 0xe frozen"
                    ]
                }
            )
        );
        expect(found).toEqual([
            { code: "kernelResets", level: "warning", subject: null, value: 2 }
        ]);
    });

    it("finds the device a kernel line names", () => {
        expect(kernelLineDevice("critical medium error, dev nvme0n1, sector 12345")).toBe(
            "nvme0n1"
        );
        expect(kernelLineDevice("EXT4-fs error (device dm-0): ext4_find_entry")).toBe("dm-0");
        expect(kernelLineDevice("sd 0:0:0:0: [sda] tag#0 Sense Key : Medium Error")).toBe("sda");
        expect(kernelLineDevice("nvme0n1: I/O Cmd(0x2) @ LBA 12345, I/O Error")).toBe("nvme0n1");
        expect(kernelLineDevice("ata1: hard resetting link")).toBeNull();
    });

    it("fails a read-only filesystem and warns on one with recorded errors", () => {
        const found = assessDisks(
            report(null, {
                readOnly: [{ mount: "/", device: "/dev/dm-0" }],
                filesystems: [{ device: "dm-0", errors: 5 }]
            })
        );
        expect(found.map((f) => `${f.code}:${f.level}`)).toEqual([
            "readOnly:critical",
            "filesystemErrors:warning"
        ]);
    });

    it("lists the worst first", () => {
        const found = assessDisks(report({ percentageUsed: 95, mediaErrors: 2 }));
        expect(found[0]?.level).toBe("critical");
        expect(worstLevel(found)).toBe("critical");
        expect(worstLevel([])).toBeNull();
    });
});

describe("isNews", () => {
    const now = 1_000_000_000;
    const failing = assessDisks(report({ mediaErrors: 1 }));

    it("is news the first time, and never for a healthy machine", () => {
        expect(isNews(failing, null)).toBe(true);
        expect(isNews([], null)).toBe(false);
    });

    it("is not news again while nothing changed, however long it stands", () => {
        expect(isNews(failing, announcedFrom(failing, now))).toBe(false);
    });

    it("is news when a count grew, and not when it stayed or went down", () => {
        const grown = assessDisks(report({ mediaErrors: 50 }));
        expect(isNews(grown, announcedFrom(failing, now))).toBe(true);
        expect(isNews(failing, announcedFrom(grown, now))).toBe(false);
    });

    it("is not news for a count on a record from before counts were kept", () => {
        const { values: _values, ...old } = announcedFrom(failing, now);
        const grown = assessDisks(report({ mediaErrors: 50 }));
        expect(isNews(grown, old)).toBe(false);
    });

    it("is not news for a temperature moving either way", () => {
        const hot = assessDisks(report({ criticalWarning: 0b10, temperatureC: 70 }));
        const hotter = assessDisks(report({ criticalWarning: 0b10, temperatureC: 75 }));
        expect(hot.map((f) => f.code)).toEqual(["hot"]);
        expect(isNews(hotter, announcedFrom(hot, now))).toBe(false);
        expect(isNews(hot, announcedFrom(hotter, now))).toBe(false);
    });

    it("is news when the spare shrinks, and not when it grows back", () => {
        const low = assessDisks(report({ availableSpare: 8 }));
        const lower = assessDisks(report({ availableSpare: 3 }));
        expect(isNews(lower, announcedFrom(low, now))).toBe(true);
        expect(isNews(low, announcedFrom(lower, now))).toBe(false);
    });

    it("is news for a new critical-warning bit, whatever the number does", () => {
        const one = assessDisks(report({ criticalWarning: 0b1000 }));
        const other = assessDisks(report({ criticalWarning: 0b0100 }));
        const both = assessDisks(report({ criticalWarning: 0b1100 }));
        expect(isNews(other, announcedFrom(one, now))).toBe(true);
        expect(isNews(both, announcedFrom(one, now))).toBe(true);
        expect(isNews(one, announcedFrom(both, now))).toBe(false);
        expect(isNews(one, announcedFrom(one, now))).toBe(false);
    });

    it("is news for a new finding and for a warning that became critical", () => {
        const worn = assessDisks(report({ percentageUsed: 95 }));
        expect(isNews(failing, announcedFrom(worn, now))).toBe(true);
        const worse = assessDisks(report({ percentageUsed: 100 }));
        expect(isNews(worse, announcedFrom(worn, now))).toBe(true);
    });
});

describe("lifetime media errors", () => {
    const now = 1_000_000_000;
    const at = (errors: number) => report({ mediaErrors: errors });
    const level = (errors: number, counters: ReturnType<typeof nextCounters>, when: number) =>
        assessDisks(at(errors), counters, when).map((f) => `${f.code}:${f.level}`);

    it("is critical when the count first appears and while it grew in the last week", () => {
        const first = nextCounters(at(1), {}, now);
        expect(level(1, first, now)).toEqual(["mediaErrors:critical"]);
        expect(level(1, first, now + GROWTH_WINDOW_MS - 1)).toEqual(["mediaErrors:critical"]);
    });

    it("drops to a warning once the count has not grown for a week, so no copy or new notice follows", () => {
        const first = nextCounters(at(1), {}, now);
        const later = now + GROWTH_WINDOW_MS;
        const kept = nextCounters(at(1), first, later);
        expect(kept).toEqual(first);
        const found = assessDisks(at(1), kept, later);
        expect(found.map((f) => `${f.code}:${f.level}`)).toEqual(["mediaErrorsSteady:warning"]);
        expect(shouldBackupNow(found, null)).toBe(false);
        const critical = assessDisks(at(1), first, now);
        expect(isNews(found, announcedFrom(critical, now))).toBe(false);
    });

    it("is critical again, and news, the moment the count grows", () => {
        const later = now + GROWTH_WINDOW_MS * 2;
        const steady = { "mediaErrors:nvme0n1": { value: 1, changedAt: now } };
        const quiet = assessDisks(at(1), steady, later);
        const grown = nextCounters(at(2), steady, later);
        expect(grown["mediaErrors:nvme0n1"]).toEqual({ value: 2, changedAt: later });
        const found = assessDisks(at(2), grown, later);
        expect(found.map((f) => `${f.code}:${f.level}`)).toEqual(["mediaErrors:critical"]);
        expect(isNews(found, announcedFrom(quiet, later))).toBe(true);
    });

    it("forgets a disk whose count is gone, as a replaced one", () => {
        expect(nextCounters(at(0), { "mediaErrors:nvme0n1": { value: 1, changedAt: now } }, now)).toEqual({});
    });
});

describe("shouldBackupNow", () => {
    const now = 1_000_000_000;
    const failing = assessDisks(report({ mediaErrors: 1 }));
    const warning = assessDisks(report({ percentageUsed: 92 }));

    it("copies at once for a critical disk that was never copied for", () => {
        expect(shouldBackupNow(failing, null)).toBe(true);
    });

    it("does not for a warning or a healthy machine", () => {
        expect(shouldBackupNow(warning, null)).toBe(false);
        expect(shouldBackupNow([], null)).toBe(false);
    });

    it("copies again only once the disk got worse, never on a timer", () => {
        expect(shouldBackupNow(failing, announcedFrom(failing, now))).toBe(false);
        const grown = assessDisks(report({ mediaErrors: 3 }));
        expect(shouldBackupNow(grown, announcedFrom(failing, now))).toBe(true);
    });
});

describe("a record from before counts were kept", () => {
    const now = 1_000_000_000;
    const failing = assessDisks(report({ mediaErrors: 1 }));
    const grown = assessDisks(report({ mediaErrors: 50 }));
    const { values: _values, ...legacy } = announcedFrom(failing, now);

    it("is judged on the counts kept with it", () => {
        const said = withCounts(legacy, failing);
        expect(isNews(failing, said)).toBe(false);
        expect(isNews(grown, said)).toBe(true);
    });

    it("keeps a record that already has its counts, and nothing for none", () => {
        const kept = announcedFrom(failing, now);
        expect(withCounts(kept, grown)).toBe(kept);
        expect(withCounts(null, failing)).toBeNull();
    });

    it("counts a copy taken before it was kept as taken for what was kept", () => {
        const copied = copiedFor(undefined, now, failing);
        expect(shouldBackupNow(failing, copied)).toBe(false);
        expect(shouldBackupNow(grown, copied)).toBe(true);
        expect(copiedFor(undefined, null, failing)).toBeNull();
        expect(copiedFor(null, now, [])).toBeNull();
        const kept = announcedFrom(grown, now);
        expect(copiedFor(kept, now, failing)).toBe(kept);
    });

    it("never copies again for a temperature that only rose", () => {
        const hotFailing = assessDisks(
            report({ mediaErrors: 1, criticalWarning: 0b10, temperatureC: 70 })
        );
        const hotter = assessDisks(
            report({ mediaErrors: 1, criticalWarning: 0b10, temperatureC: 80 })
        );
        expect(shouldBackupNow(hotter, announcedFrom(hotFailing, now))).toBe(false);
    });
});
