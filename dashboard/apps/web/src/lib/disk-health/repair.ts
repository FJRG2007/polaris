/**
 * Mending the file systems of a machine Polaris manages.
 *
 * Only for damage a check can mend. A disk that is itself failing gets worse with
 * every read of it, so there the answer stays what the warning says: copy the data off
 * and replace the disk.
 *
 * Server-only.
 */

import type { DiskFinding } from "./assess";
import { HostdClient } from "@polaris/hostd-client";
import { onServer } from "@/lib/deploy/server-space";
import { DISK_REPAIR_SCRIPT } from "./repair-script";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { hostScriptCommand } from "@/lib/overload-guard/upkeep";

/** Whether a check would help: errors in a file system, on a disk that still works. */
export function canRepair(findings: readonly DiskFinding[]): boolean {
    return (
        findings.some((one) => one.code === "filesystemErrors") &&
        !findings.some((one) => one.level === "critical")
    );
}

export type RepairAnswer = "scheduled" | "read-only" | "unsupported" | "unreachable";

/** Restart the machine in a minute to mend it. */
export async function scheduleRepair(machine: string): Promise<RepairAnswer> {
    let said: string | null;
    if (machine === LOCAL_MACHINE) {
        const answer = await new HostdClient().hostSecurity("disk-repair").catch(() => null);
        said = answer === null || typeof answer === "string" ? null : answer.output;
    } else said = await onServer(machine, hostScriptCommand(DISK_REPAIR_SCRIPT));
    const answer = /^POLARIS_DISK_REPAIR=(scheduled|read-only|unsupported)$/m.exec(said ?? "")?.[1];
    return (answer as RepairAnswer | undefined) ?? "unreachable";
}
