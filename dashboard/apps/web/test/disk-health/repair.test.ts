/** Mending a file system: when it is offered, and the script the two sides share. What it
 *  does is tried on a real machine by the virtual machines workflow. */

import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import type { DiskFinding } from "@/lib/disk-health/assess";

let said: string | null = null;
const asked: string[] = [];
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null, setSetting: vi.fn() }));
vi.mock("@/lib/deploy/image-store-lock", () => ({ LOCAL_MACHINE: "local" }));
vi.mock("@/lib/deploy/server-space", () => ({
    onServer: async (id: string) => {
        asked.push(id);
        return said;
    }
}));

const { DISK_REPAIR_SCRIPT } = await import("@/lib/disk-health/repair-script");
const { canRepair, scheduleRepair } = await import("@/lib/disk-health/repair");

const errors: DiskFinding = {
    code: "filesystemErrors",
    level: "warning",
    subject: "sda1",
    value: 3
};

it("runs the same script as the host daemon", () => {
    const rust = readFileSync(
        new URL("../../../../../crates/polaris-hostd/src/host_security.rs", import.meta.url),
        "utf8"
    );
    expect(rust).toContain(`r#"${DISK_REPAIR_SCRIPT}"#`);
    expect(spawnSync("sh", ["-n", "-c", DISK_REPAIR_SCRIPT]).status).toBe(0);
});

it("is offered for a damaged file system, never on a disk that is failing", () => {
    expect(canRepair([errors])).toBe(true);
    expect(canRepair([])).toBe(false);
    expect(canRepair([errors, { ...errors, code: "badSectors", level: "critical" }])).toBe(false);
    expect(canRepair([{ ...errors, code: "wearHigh" }])).toBe(false);
});

it("believes only what the machine says it did", async () => {
    said = "noise\nPOLARIS_DISK_REPAIR=scheduled\n";
    expect(await scheduleRepair("s1")).toBe("scheduled");
    said = "POLARIS_DISK_REPAIR=read-only\n";
    expect(await scheduleRepair("s1")).toBe("read-only");
    said = "permission denied";
    expect(await scheduleRepair("s1")).toBe("unreachable");
    said = null;
    expect(await scheduleRepair("s1")).toBe("unreachable");
    expect(asked).toHaveLength(4);
});
