/**
 * Reads off a server how many services it can start at the same time right now
 * (`lanes-rule.ts`).
 *
 * Server-only.
 */

import { cpus } from "node:os";
import { prisma } from "@polaris/db";
import { readFile } from "node:fs/promises";
import { lanesFor } from "./lanes-rule";

export async function lanesOn(targetId: string): Promise<number> {
    const target = await prisma.deployTarget.findUnique({
        where: { id: targetId },
        select: { kind: true, hostId: true }
    });
    if (!target) return 1;
    if (target.kind === "local" || !target.hostId)
        return lanesFor(cpus().length, await readFile("/proc/meminfo", "utf8"));
    const { onServer } = await import("./server-space");
    const said = (await onServer(target.hostId, "nproc; cat /proc/meminfo")) ?? "";
    return lanesFor(Number.parseInt(said, 10), said);
}
