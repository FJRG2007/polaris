/**
 * Which deployed services run on the host's own network, and bringing the ones
 * that should onto it.
 *
 * Only Polaris's Matter bridge does (`template.hostNetwork` in the catalog): its
 * device discovery is multicast, which no container network carries. The answer
 * is read from the catalog, never stored, so an install made before the setting
 * existed picks it up on its next deploy with nothing to migrate.
 */

import { getCapabilities } from "@polaris/config";
import { prisma } from "@polaris/db";
import { findApp } from "@/lib/apps/catalog";
import { isReleaseImage } from "@polaris/deploy";

/** What decides whether a service may run on the host's network. */
export interface HostNetworkSubject {
    readonly id: string;
    readonly target: { readonly kind: string; readonly runtime: string };
    readonly volumes: readonly { readonly kind: string }[];
}

/** What the daemon reports. Anything that stops the answer from being read is
 *  a no: the service stays on an isolated network. */
function daemonAllowsHostNetwork(): boolean {
    try {
        return getCapabilities().hostNetwork === true;
    } catch {
        return false;
    }
}

/**
 * The registry image the service runs on the host's network, or null when it
 * stays on an isolated one. Needs a daemon that says it can, this machine's own
 * compose runtime (a remote server has no daemon to vouch for the image), and
 * only named volumes - a share cannot be handed to it.
 */
export async function hostNetworkImageFor(app: HostNetworkSubject): Promise<string | null> {
    if (!daemonAllowsHostNetwork()) return null;
    if (app.target.kind !== "local" || app.target.runtime !== "compose") return null;
    if (app.volumes.some((volume) => volume.kind !== "volume")) return null;
    const install = await prisma.installedApp.findFirst({
        where: { applicationId: app.id, status: { not: "removed" } },
        select: { catalogId: true }
    });
    const template = install ? findApp(install.catalogId)?.template : undefined;
    return template?.hostNetwork === true && template.image ? template.image : null;
}

/** Whether a release was started on the host's network: it ran the registry's
 *  image itself, where every other release runs a kept copy of it. */
export function ranOnHostNetwork(imageTag: string | null | undefined): boolean {
    return typeof imageTag === "string" && imageTag !== "" && !isReleaseImage(imageTag);
}

/** Whether the service's running release is on the host's network, so its API
 *  answers on its own port of the machine rather than on a published one. */
export async function runsOnHostNetwork(applicationId: string): Promise<boolean> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId },
        select: { currentDeploymentId: true }
    });
    if (!app?.currentDeploymentId) return false;
    const install = await prisma.installedApp.findFirst({
        where: { applicationId, status: { not: "removed" } },
        select: { catalogId: true }
    });
    if (!install || findApp(install.catalogId)?.template?.hostNetwork !== true) return false;
    const current = await prisma.deployment.findUnique({
        where: { id: app.currentDeploymentId },
        select: { imageTag: true }
    });
    return ranOnHostNetwork(current?.imageTag);
}

/** One attempt at a time per service, and not again within this window: a daemon
 *  that refuses the image would otherwise be asked on every screen that looks. */
const RETRY_AFTER_MS = 15 * 60_000;
const attempts = new Map<string, number>();

/**
 * Redeploy a service onto the host's network when it should be on it and its
 * running release is not. The next deploy plans it that way (see `buildAppPlan`),
 * keeping the service's named volumes, so the Matter fabric survives. Resolves to
 * whether a deploy was started.
 */
export async function reconcileHostNetwork(applicationId: string, ownerId: string): Promise<boolean> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId },
        select: {
            id: true,
            desiredState: true,
            currentDeploymentId: true,
            target: { select: { kind: true, runtime: true } },
            volumes: { select: { kind: true } }
        }
    });
    if (!app || app.desiredState !== "running" || !app.currentDeploymentId) return false;
    if (!(await hostNetworkImageFor(app))) return false;
    const current = await prisma.deployment.findUnique({
        where: { id: app.currentDeploymentId },
        select: { imageTag: true, status: true }
    });
    if (!current || current.status !== "running" || ranOnHostNetwork(current.imageTag)) return false;
    const last = attempts.get(applicationId);
    if (last !== undefined && Date.now() - last < RETRY_AFTER_MS) return false;
    attempts.set(applicationId, Date.now());
    const busy = await prisma.deployment.count({
        where: {
            deployableId: applicationId,
            status: { in: ["queued", "building", "deploying"] }
        }
    });
    if (busy > 0) return false;
    const { deployApplication } = await import("@/lib/deploy-service");
    await deployApplication(applicationId, ownerId, null, { trigger: "settings" });
    return true;
}
