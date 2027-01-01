/**
 * How closed a service's container is: whether it may write outside its volumes,
 * and whether an image that runs as root is refused. The next deploy follows it.
 */

import { prisma } from "@polaris/db";
import type { AppDeployPlan } from "@polaris/deploy";
import { ALWAYS_WRITABLE, OPEN, storedHardening, type Hardening } from "./hardening-schema";

export async function readHardening(applicationId: string, ownerId: string): Promise<Hardening> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { hardening: true }
    });
    if (!app) throw new Error("Application not found");
    return storedHardening(app.hardening);
}

/** False when nothing changed. */
export async function setHardening(
    applicationId: string,
    ownerId: string,
    next: Hardening
): Promise<boolean> {
    const same = JSON.stringify(await readHardening(applicationId, ownerId)) === JSON.stringify(next);
    if (same) return false;
    await prisma.application.update({
        where: { id: applicationId },
        data: { hardening: JSON.stringify(next) === JSON.stringify(OPEN) ? null : JSON.stringify(next) }
    });
    return true;
}

/** The part of a deploy plan it decides. */
export function hardeningPlan(
    stored: string | null
): Pick<AppDeployPlan, "readOnly" | "refuseRoot"> {
    const { readOnly, writable, refuseRoot } = storedHardening(stored);
    return {
        ...(readOnly ? { readOnly: { tmpfs: [...ALWAYS_WRITABLE, ...writable] } } : {}),
        ...(refuseRoot ? { refuseRoot } : {})
    };
}
