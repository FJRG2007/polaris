/**
 * Reading what a disk said: smartctl's text, the daemon's JSON and the SSH
 * script's lines all end as one report. A reading that is not understood must be
 * null, never a disk that passed.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    DISK_HEALTH_SCRIPT,
    KERNEL_TROUBLE_PATTERN,
    NOT_A_DISK_PATTERN
} from "@/lib/disk-health/script";
import { parseSmartctl, reportFromHostd, reportFromScript } from "@/lib/disk-health/report";

const NVME = `smartctl 7.4 2023-08-01 r5530 [x86_64-linux-6.8.0] (local build)
=== START OF SMART DATA SECTION ===
SMART overall-health self-assessment test result: PASSED

SMART/Health Information (NVMe Log 0x02)
Critical Warning:                   0x04
Temperature:                        41 Celsius
Available Spare:                    100%
Available Spare Threshold:          10%
Percentage Used:                    3%
Media and Data Integrity Errors:    1,204
Error Information Log Entries:      9
`;

const ATA = `SMART overall-health self-assessment test result: FAILED!
ID# ATTRIBUTE_NAME          FLAG     VALUE WORST THRESH TYPE      UPDATED  WHEN_FAILED RAW_VALUE
  5 Reallocated_Sector_Ct   0x0033   100   100   010    Pre-fail  Always       -       35
  9 Power_On_Hours          0x0032   090   090   000    Old_age   Always       -       8123
197 Current_Pending_Sector  0x0032   100   100   000    Old_age   Always       -       2
198 Offline_Uncorrectable   0x0030   100   100   000    Old_age   Offline      -       1
`;

describe("parseSmartctl", () => {
    it("reads the NVMe block", () => {
        expect(parseSmartctl(NVME)).toMatchObject({
            passed: true,
            criticalWarning: 4,
            temperatureC: 41,
            availableSpare: 100,
            availableSpareThreshold: 10,
            percentageUsed: 3,
            mediaErrors: 1204
        });
    });

    it("reads the ATA attributes and a failed verdict", () => {
        expect(parseSmartctl(ATA)).toMatchObject({
            passed: false,
            reallocated: 35,
            pending: 2,
            uncorrectable: 1
        });
    });

    it("reads a SCSI health status", () => {
        expect(parseSmartctl("SMART Health Status: OK")?.passed).toBe(true);
        expect(
            parseSmartctl("SMART Health Status: FAILURE PREDICTION THRESHOLD EXCEEDED")?.passed
        ).toBe(false);
    });

    it("is null for output it does not understand, never a disk that passed", () => {
        expect(parseSmartctl("")).toBeNull();
        expect(
            parseSmartctl("Smartctl open device: /dev/sda failed: Permission denied")
        ).toBeNull();
    });
});

describe("reportFromHostd", () => {
    const body = {
        disks: [
            {
                device: "nvme0n1",
                kind: "nvme",
                model: "Samsung 980",
                sizeBytes: 500_107_862_016,
                smart: {
                    criticalWarning: 0,
                    availableSpare: 100,
                    availableSpareThreshold: 10,
                    percentageUsed: 1,
                    mediaErrors: 0,
                    temperatureC: 38
                },
                smartctl: null
            },
            {
                device: "sda",
                kind: "other",
                model: null,
                sizeBytes: null,
                smart: null,
                smartctl: ATA
            }
        ],
        kernel: ["Buffer I/O error on dev dm-0"],
        filesystems: [
            { device: "dm-0", errors: 3 },
            { device: "sdb1", errors: 0 }
        ]
    };

    it("keeps the controller's own log, and falls back to smartctl's text", () => {
        const report = reportFromHostd(body);
        expect(report?.disks[0]?.smart).toMatchObject({
            mediaErrors: 0,
            temperatureC: 38,
            passed: null
        });
        expect(report?.disks[1]?.smart).toMatchObject({ passed: false, pending: 2 });
    });

    it("lists only filesystems that recorded errors", () => {
        expect(reportFromHostd(body)?.filesystems).toEqual([{ device: "dm-0", errors: 3 }]);
    });

    it("refuses a shape it does not know", () => {
        expect(reportFromHostd(null)).toBeNull();
        expect(reportFromHostd({ disks: [{ device: "x", kind: "floppy" }] })).toBeNull();
        expect(reportFromHostd({ disks: "none" })).toBeNull();
    });
});

describe("reportFromScript", () => {
    const output = [
        "dh_disk=nvme0n1\tSamsung SSD 980\t976773168",
        ...NVME.split("\n").map((line) => `dh_smart=nvme0n1\t${line}`),
        "dh_disk=sda\t\t1000",
        "dh_kernel=[ 10.5] Buffer I/O error on dev dm-0, logical block 1",
        "dh_fserr=dm-0\t4",
        "dh_fserr=sdb1\t0",
        "dh_ro=/\t/dev/mapper/ubuntu--vg-root",
        "something else entirely"
    ].join("\n");

    it("reads every kind of line", () => {
        const report = reportFromScript(output);
        expect(report.disks.map((d) => d.device)).toEqual(["nvme0n1", "sda"]);
        expect(report.disks[0]).toMatchObject({
            kind: "nvme",
            model: "Samsung SSD 980",
            sizeBytes: 976773168 * 512
        });
        expect(report.disks[0]?.smart?.mediaErrors).toBe(1204);
        expect(report.disks[1]?.smart).toBeNull();
        expect(report.kernel).toEqual(["[ 10.5] Buffer I/O error on dev dm-0, logical block 1"]);
        expect(report.filesystems).toEqual([{ device: "dm-0", errors: 4 }]);
        expect(report.readOnly).toEqual([{ mount: "/", device: "/dev/mapper/ubuntu--vg-root" }]);
    });

    it("is an empty report for an empty answer", () => {
        expect(reportFromScript("")).toEqual({
            disks: [],
            kernel: [],
            filesystems: [],
            readOnly: []
        });
    });
});

describe("the SSH script and the daemon agree on what trouble is", () => {
    const rust = readFileSync(
        new URL("../../../../../crates/polaris-hostd/src/disk_health.rs", import.meta.url),
        "utf8"
    );

    it("lists every phrase the daemon matches (a disk both read the same way)", () => {
        const phrases = [...rust.split("#[cfg(test)]")[0]!.matchAll(/^\s+"([^"]+)",$/gm)].map(
            (m) => m[1]!
        );
        const known = phrases.filter((p) => !["abort", "timeout"].includes(p));
        const pattern = KERNEL_TROUBLE_PATTERN.toLowerCase().replace(/\\/g, "");
        const missing = known
            .filter((p) => /[a-z]/.test(p) && p.length > 8)
            // The daemon spells "failed command: read" and "...: write" apart; the script groups them.
            .filter((p) => !p.startsWith("failed command"))
            .filter((p) => !pattern.includes(p));
        expect(missing).toEqual([]);
    });

    it("drops the same devices that hold no data", () => {
        const listed = /const NOT_A_DISK: &\[&str\] = &\[([^\]]+)\]/.exec(rust)?.[1] ?? "";
        const prefixes = [...listed.matchAll(/"([a-z]+)"/g)].map((m) => m[1]!);
        expect(prefixes.length).toBeGreaterThan(0);
        const notADisk = new RegExp(NOT_A_DISK_PATTERN, "i");
        for (const prefix of prefixes)
            expect(notADisk.test(`I/O error, dev ${prefix}0, sector 0`)).toBe(true);
        expect(notADisk.test("Buffer I/O error on dev sr0, logical block 0")).toBe(true);
        expect(notADisk.test("I/O error, dev sda, sector 8")).toBe(false);
        expect(notADisk.test("I/O error, dev nvme0n1, sector 8")).toBe(false);
        expect(notADisk.test("EXT4-fs error (device dm-0): ext4_find_entry")).toBe(false);
    });

    it("never fails and ends the script cleanly", () => {
        expect(DISK_HEALTH_SCRIPT.trimEnd().endsWith("true")).toBe(true);
        expect(DISK_HEALTH_SCRIPT).toContain("dmesg");
    });
});
