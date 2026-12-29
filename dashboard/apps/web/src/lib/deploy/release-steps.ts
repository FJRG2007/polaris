/**
 * What a service does around each release: the command that runs before the new one
 * starts, and how long the old one goes on answering after it. The next deploy
 * follows them.
 */

import { prisma } from "@polaris/db";
import { MIN_DRAIN_SECONDS, type ReleaseSteps } from "./release-steps-schema";

export async function readReleaseSteps(
    applicationId: string,
    ownerId: string
): Promise<ReleaseSteps> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { preDeployCommand: true, drainSeconds: true }
    });
    if (!app) throw new Error("Application not found");
    return {
        preDeployCommand: app.preDeployCommand,
        drainSeconds: app.drainSeconds ?? MIN_DRAIN_SECONDS
    };
}

/** False when nothing changed. */
export async function setReleaseSteps(
    applicationId: string,
    ownerId: string,
    next: ReleaseSteps
): Promise<boolean> {
    const current = await readReleaseSteps(applicationId, ownerId);
    if (
        current.preDeployCommand === next.preDeployCommand &&
        current.drainSeconds === next.drainSeconds
    )
        return false;
    await prisma.application.update({ where: { id: applicationId }, data: next });
    return true;
}
