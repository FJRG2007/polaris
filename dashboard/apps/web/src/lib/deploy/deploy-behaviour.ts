/**
 * What a deploy of a service does to the version already running, as the screen
 * says it: whether it changes over with no gap, and when it cannot, every reason
 * why - in the same words the deploy acts on (`deployStrategy`), so what the screen
 * promises and what the deploy does are one decision.
 */

import { prisma } from "@polaris/db";
import { hostPortForApp } from "./host-port";
import { deployStrategy, volumesNotYetMade, type DeployStrategy } from "./releases";
import { newestVersionOf } from "./image-tags";
import { imageRefOf, splitImageRef } from "./update-scan";
import { storedExternalNetworks, type ExternalNetwork } from "./external-networks";

export interface DeployBehaviourView {
    readonly strategy: DeployStrategy;
    /** Whether it has volumes, which is when sharing them is a choice at all. */
    readonly hasVolumes: boolean;
    /** Whether the choice is offered: plain compose only - swarm never lets two
     *  tasks share a volume. */
    readonly overlapChoice: boolean;
    readonly overlapVolumes: boolean;
    readonly externalNetworks: readonly ExternalNetwork[];
    /** The name it answers to on such a network when none is given. */
    readonly defaultAlias: string;
    /** Whether a release with a critical, fixable vulnerability is refused
     *  rather than only marked (see lib/security/deploy-gate.ts). */
    readonly blockVulnerableDeploys: boolean;
    /** Whether it deploys again when its image's tag gets a new version. Null for one
     *  that has no such tag: built from code, or pinned to one version. */
    readonly updateImage: boolean | null;
    /** The versions it follows, or null for just the tag it runs. */
    readonly imageVersions: string | null;
    /** The tag it runs now, when it runs from an image. */
    readonly imageTag: string | null;
}

export async function deployBehaviour(
    applicationId: string,
    ownerId: string
): Promise<DeployBehaviourView> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: {
            id: true,
            slug: true,
            keepReleases: true,
            publishPort: true,
            sourceType: true,
            sourceConfig: true,
            overlapVolumes: true,
            blockVulnerableDeploys: true,
            updateImage: true,
            tagPattern: true,
            externalNetworks: true,
            currentDeploymentId: true,
            volumes: { select: { name: true, kind: true, createdAt: true } },
            target: { select: { kind: true, hostId: true, runtime: true } }
        }
    });
    if (!app) throw new Error("Application not found");
    // Another server's edge is asked whether it takes routes from here - one
    // connection, and only for a service on another server.
    let followsPushedRoutes = true;
    if (app.target.kind !== "local" && app.target.hostId) {
        const { readServerEdge } = await import("./server-edge");
        followsPushedRoutes = await readServerEdge(app.target.hostId, ownerId)
            .then((edge) => edge.pushable)
            .catch(() => false);
    }
    const strategy = deployStrategy(app, { followsPushedRoutes }, hostPortForApp);
    // The deploy itself runs in place once more while a volume it would share is
    // not made yet, and the screen says so rather than promising no gap.
    const notYetMade = strategy.mode === "overlap" ? await volumesNotYetMade(app) : [];
    const imageRef = imageRefOf(app);
    const image = imageRef ? splitImageRef(imageRef) : null;
    return {
        strategy:
            notYetMade.length > 0
                ? { mode: "restart", reasons: [{ code: "newVolumes", names: notYetMade }] }
                : strategy,
        hasVolumes: app.volumes.length > 0,
        overlapChoice: app.volumes.length > 0 && app.target.runtime === "compose",
        overlapVolumes: app.overlapVolumes,
        externalNetworks: storedExternalNetworks(app.externalNetworks),
        defaultAlias: app.slug,
        blockVulnerableDeploys: app.blockVulnerableDeploys,
        updateImage: image ? app.updateImage : null,
        imageVersions: image ? app.tagPattern : null,
        imageTag: image?.tag ?? null
    };
}

/**
 * Follow these versions of the image, or null for only the tag it runs. Answers
 * the newest one there is now, null when none matches, and `readable: false` when
 * its registry could not be asked: the choice is kept either way.
 */
export async function setImageVersions(
    applicationId: string,
    ownerId: string,
    patterns: string | null
): Promise<{ changed: boolean; newest: string | null; readable: boolean }> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } }, sourceType: "image" },
        select: { sourceType: true, sourceConfig: true, tagPattern: true }
    });
    const ref = app ? imageRefOf(app) : null;
    const image = ref ? splitImageRef(ref) : null;
    if (!app || !image) throw new Error("Application not found");
    const changed = app.tagPattern !== patterns;
    if (changed) {
        await prisma.application.update({
            where: { id: applicationId },
            data: { tagPattern: patterns }
        });
    }
    if (patterns === null) return { changed, newest: null, readable: true };
    try {
        const newest = await newestVersionOf({ id: applicationId, ownerId }, image.image, patterns);
        return { changed, newest, readable: true };
    } catch {
        return { changed, newest: null, readable: false };
    }
}

/** Deploy again by itself when the image gets a new version, or not. False when nothing
 *  changed. */
export async function setUpdateImage(
    applicationId: string,
    ownerId: string,
    value: boolean
): Promise<boolean> {
    const { count } = await prisma.application.updateMany({
        where: {
            id: applicationId,
            environment: { project: { ownerId } },
            sourceType: "image",
            updateImage: !value
        },
        data: { updateImage: value }
    });
    return count > 0;
}

/** Refuse releases a scan found a critical, fixable vulnerability in, or only
 *  mark them. The next deploy is checked. False when nothing changed. */
export async function setBlockVulnerableDeploys(
    applicationId: string,
    ownerId: string,
    value: boolean
): Promise<boolean> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { blockVulnerableDeploys: true }
    });
    if (!app) throw new Error("Application not found");
    if (app.blockVulnerableDeploys === value) return false;
    await prisma.application.update({
        where: { id: applicationId },
        data: { blockVulnerableDeploys: value }
    });
    return true;
}

/** Let a service with volumes change over beside its running version, or not.
 *  The next deploy does it. False when nothing changed. */
export async function setOverlapVolumes(
    applicationId: string,
    ownerId: string,
    value: boolean
): Promise<boolean> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { overlapVolumes: true }
    });
    if (!app) throw new Error("Application not found");
    if (app.overlapVolumes === value) return false;
    await prisma.application.update({
        where: { id: applicationId },
        data: { overlapVolumes: value }
    });
    return true;
}
