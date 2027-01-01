"use server";

/**
 * What a deploy does to the running version of a service, and the two settings
 * that change it: sharing volumes for the change-over, and the networks of the
 * operator's own it joins. Both change how it runs, so they ask for
 * `service.configure`; reading them asks for nothing more than seeing the project.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { firstIssue, reply } from "./reply";
import { requirePermission } from "@/lib/session";
import type { NamespaceKey } from "@/lib/i18n/types";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { setExternalNetworks } from "@/lib/deploy/external-networks";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { readReleaseSteps, setReleaseSteps } from "@/lib/deploy/release-steps";
import { releaseStepsSchema, type ReleaseSteps } from "@/lib/deploy/release-steps-schema";
import { tagPatternSchema } from "@/lib/deploy/tags";
import { externalNetworksSchema } from "@/lib/deploy/external-networks-schema";
import type { RestartPolicy } from "@polaris/deploy";
import { hardeningSchema, type Hardening } from "@/lib/deploy/hardening-schema";
import { readHardening, setHardening } from "@/lib/deploy/hardening";
import { overloadPrioritySchema, type OverloadPriority } from "@/lib/overload-guard/report";
import { readOverloadPriority, setOverloadPriority } from "@/lib/deploy/overload-priority";
import { readRestartPolicy, restartPolicySchema, setRestartPolicy } from "@/lib/deploy/restart-policy";
import {
    deployBehaviour,
    setBlockVulnerableDeploys,
    setOverlapVolumes,
    setImageVersions,
    setUpdateImage,
    type DeployBehaviourView
} from "@/lib/deploy/deploy-behaviour";

const DEPLOY_PATH = "/apps/deploy";

async function failure(
    caught: unknown,
    fallback: NamespaceKey<"deployServer">
): Promise<{ error: string }> {
    console.error("polaris: a deploy behavior action failed:", caught);
    return { error: await reply(fallback) };
}

export async function deployBehaviourAction(
    applicationId: string
): Promise<{ error?: string; view?: DeployBehaviourView }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { view: await deployBehaviour(applicationId, access.ownerId) };
    } catch (caught) {
        return failure(caught, "behaviour.loadFailed");
    }
}

export async function setOverlapVolumesAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = z.boolean().safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setOverlapVolumes(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.overlapVolumes",
            targetType: "application",
            targetId: applicationId,
            metadata: { overlapVolumes: parsed.data }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function setBlockVulnerableDeploysAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = z
        .object({ applicationId: z.string().uuid(), value: z.boolean() })
        .safeParse({ applicationId, value });
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    const { applicationId: id, value: block } = parsed.data;
    try {
        const access = await requireApplicationAccess(id, user.id, "service.configure");
        if (!(await setBlockVulnerableDeploys(id, access.ownerId, block))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.blockVulnerableDeploys",
            targetType: "application",
            targetId: id,
            metadata: { blockVulnerableDeploys: block }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function setUpdateImageAction(
    applicationId: string,
    value: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = z
        .object({ applicationId: z.string().uuid(), value: z.boolean() })
        .safeParse({ applicationId, value });
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    const { applicationId: id, value: updateImage } = parsed.data;
    try {
        const access = await requireApplicationAccess(id, user.id, "service.configure");
        if (!(await setUpdateImage(id, access.ownerId, updateImage))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.updateImage",
            targetType: "application",
            targetId: id,
            metadata: { updateImage }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

/** Follow these versions of the service's image, or "" for the tag it runs. */
export async function setImageVersionsAction(
    applicationId: string,
    value: string
): Promise<{ error?: string; newest?: string | null; readable?: boolean }> {
    const user = await requirePermission("deploy.manage");
    const id = z.string().uuid().safeParse(applicationId);
    const patterns = z
        .union([z.string().trim().length(0).transform(() => null), tagPatternSchema])
        .safeParse(value);
    if (!id.success) return { error: await reply("behaviour.saveFailed") };
    if (!patterns.success) return { error: await reply("behaviour.imageVersions") };
    try {
        const access = await requireApplicationAccess(id.data, user.id, "service.configure");
        const { changed, newest, readable } = await setImageVersions(
            id.data,
            access.ownerId,
            patterns.data
        );
        if (changed) {
            await recordDeployAudit({
                actorId: user.id,
                action: "deploy.app.updateImage",
                targetType: "application",
                targetId: id.data,
                metadata: { versions: patterns.data }
            });
            revalidatePath(DEPLOY_PATH);
        }
        return { newest, readable };
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function setExternalNetworksAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = externalNetworksSchema.safeParse(value);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setExternalNetworks(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.externalNetworks",
            targetType: "application",
            targetId: applicationId,
            metadata: { networks: parsed.data.map((entry) => entry.name) }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function restartPolicyAction(
    applicationId: string
): Promise<{ error?: string; policy?: RestartPolicy }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { policy: await readRestartPolicy(applicationId, access.ownerId) };
    } catch (caught) {
        return failure(caught, "behaviour.loadFailed");
    }
}

export async function setRestartPolicyAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = restartPolicySchema.safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setRestartPolicy(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.restartPolicy",
            targetType: "application",
            targetId: applicationId,
            metadata: { ...parsed.data }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function overloadPriorityAction(
    applicationId: string
): Promise<{ error?: string; priority?: OverloadPriority }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { priority: await readOverloadPriority(applicationId, access.ownerId) };
    } catch (caught) {
        return failure(caught, "behaviour.loadFailed");
    }
}

export async function setOverloadPriorityAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = overloadPrioritySchema.safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setOverloadPriority(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.overloadPriority",
            targetType: "application",
            targetId: applicationId,
            metadata: { priority: parsed.data }
        });
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function hardeningAction(
    applicationId: string
): Promise<{ error?: string; hardening?: Hardening }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { hardening: await readHardening(applicationId, access.ownerId) };
    } catch (caught) {
        return failure(caught, "behaviour.loadFailed");
    }
}

export async function setHardeningAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = hardeningSchema.safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setHardening(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.hardening",
            targetType: "application",
            targetId: applicationId,
            metadata: { ...parsed.data }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}

export async function releaseStepsAction(
    applicationId: string
): Promise<{ error?: string; steps?: ReleaseSteps }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return { steps: await readReleaseSteps(applicationId, access.ownerId) };
    } catch (caught) {
        return failure(caught, "behaviour.loadFailed");
    }
}

export async function setReleaseStepsAction(
    applicationId: string,
    value: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = releaseStepsSchema.safeParse(value);
    if (!parsed.success) return { error: await reply("behaviour.saveFailed") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        if (!(await setReleaseSteps(applicationId, access.ownerId, parsed.data))) return {};
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.releaseSteps",
            targetType: "application",
            targetId: applicationId,
            // Not the command itself: people put credentials in them.
            metadata: {
                command: parsed.data.preDeployCommand !== null,
                drainSeconds: parsed.data.drainSeconds
            }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "behaviour.saveFailed");
    }
}
