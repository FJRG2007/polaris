/**
 * Whether a service may be restarted to keep the server it runs on from going
 * down (lib/overload-guard). Handed to the server on the next pass, a minute away;
 * nothing is redeployed.
 */

import { prisma } from "@polaris/db";
import { overloadPriorityOf, type OverloadPriority } from "@/lib/overload-guard/report";

export async function readOverloadPriority(
    applicationId: string,
    ownerId: string
): Promise<OverloadPriority> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { overloadPriority: true }
    });
    if (!app) throw new Error("Application not found");
    return overloadPriorityOf(app.overloadPriority);
}

/** Store it. False when nothing changed. */
export async function setOverloadPriority(
    applicationId: string,
    ownerId: string,
    next: OverloadPriority
): Promise<boolean> {
    if ((await readOverloadPriority(applicationId, ownerId)) === next) return false;
    await prisma.application.update({
        where: { id: applicationId },
        data: { overloadPriority: next }
    });
    return true;
}
