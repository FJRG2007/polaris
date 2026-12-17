/**
 * Deciding that a disk is failing: each threshold, what is news, and when an
 * emergency copy is taken. Pure, so every rule is a case here.
 */

import { describe, expect, it } from "vitest";
import {
    announcedFrom,
    assessDisks,
    isNews,
    kernelLineDevice,
    shouldBackupNow,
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

    it("is news for a new finding and for a warning that became critical", () => {
        const worn = assessDisks(report({ percentageUsed: 95 }));
        expect(isNews(failing, announcedFrom(worn, now))).toBe(true);
        const worse = assessDisks(report({ percentageUsed: 100 }));
        expect(isNews(worse, announcedFrom(worn, now))).toBe(true);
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
