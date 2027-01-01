"use server";

/** The repositories a project trusts to deploy it from their own pipelines. */

import { z } from "zod";
import { reply } from "./reply";
import { prisma } from "@polaris/db";
import * as rules from "@/lib/deploy/ci/rules";
import { ciRuleSchema } from "@/lib/deploy/ci/rule";
import { publicAppUrl } from "@/lib/domain-service";
import type { NamespaceKey } from "@/lib/i18n/types";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as project from "@/lib/deploy-project-access";
import { describeServiceSource } from "@/lib/deploy/service-source";
import { requirePermission, userHasManage } from "@/lib/session";

/** A service as a job names it, and whether it is built from the folder it sends. */
export interface CiService {
    ref: string;
    uploaded: boolean;
}

export interface CiRulesView {
    rules: rules.CiRuleView[];
    services: CiService[];
    canEdit: boolean;
    /** Where a job outside this network finds this Polaris, or null when it cannot. */
    url: string | null;
}

async function failure(caught: unknown, fallback: NamespaceKey<"deployServer">) {
    if (caught instanceof rules.CiRuleExists) return { error: await reply("ci.exists") };
    console.error("polaris: a trusted repository action failed:", caught);
    return { error: await reply(fallback) };
}

/** The services this person may deploy, by the name a job calls them. */
async function services(access: project.ProjectAccess): Promise<CiService[]> {
    if (!project.accessCan(access, "deploy.run")) return [];
    const { projectId, environmentIds } = access;
    const rows = await prisma.application.findMany({
        where: {
            environment: { projectId, ...(environmentIds ? { id: { in: [...environmentIds] } } : {}) }
        },
        orderBy: { createdAt: "asc" },
        select: {
            slug: true,
            sourceType: true,
            sourceConfig: true,
            deployBranch: true,
            environment: { select: { slug: true, project: { select: { slug: true } } } }
        }
    });
    return rows.map(({ environment, slug, ...source }) => ({
        ref: `${environment.project.slug}/${environment.slug}/${slug}`,
        uploaded: describeServiceSource({ ...source, environmentBranch: null }).kind === "upload"
    }));
}

export async function listCiRulesAction(
    projectId: string
): Promise<{ error?: string; data?: CiRulesView }> {
    const user = await requirePermission("deploy.read");
    try {
        const id = z.string().uuid().parse(projectId);
        const access = await project.requireProjectAccess(id, user.id, "project.settings");
        const canEdit =
            project.accessCanChangeByApi(access) && (await userHasManage(user, "deploy.manage"));
        const [list, named, url] = await Promise.all([
            rules.listCiRules(id),
            services(access),
            publicAppUrl()
        ]);
        return { data: { rules: list, services: named, canEdit, url } };
    } catch (caught) {
        return failure(caught, "ci.loadFailed");
    }
}

export async function addCiRuleAction(
    input: unknown
): Promise<{ error?: string; rule?: rules.CiRuleView }> {
    const user = await requirePermission("deploy.manage");
    const parsed = ciRuleSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("ci.checkDetails") };
    try {
        const { projectId, repository, branch, environment } = parsed.data;
        const access = await project.requireProjectAccess(projectId, user.id, "project.settings");
        // Its jobs act with the access of whoever adds it, and never more.
        if (!project.accessCanChangeByApi(access))
            return { error: await reply("tokens.beyondYourAccess") };
        const rule = await rules.addCiRule(parsed.data, user.id);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.project.ci.trust",
            orgId: access.orgId ?? undefined,
            targetType: "project",
            targetId: projectId,
            metadata: { repository, branch, environment }
        });
        return { rule };
    } catch (caught) {
        return failure(caught, "ci.saveFailed");
    }
}

const targetSchema = z.object({ projectId: z.string().uuid(), id: z.string().uuid() });

export async function removeCiRuleAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = targetSchema.safeParse(input);
    if (!parsed.success) return { error: await reply("ci.checkDetails") };
    const { projectId, id } = parsed.data;
    try {
        const access = await project.requireProjectAccess(projectId, user.id, "project.settings");
        if (await rules.removeCiRule(projectId, id))
            await recordDeployAudit({
                actorId: user.id,
                action: "deploy.project.ci.untrust",
                orgId: access.orgId ?? undefined,
                targetType: "project",
                targetId: projectId
            });
        return {};
    } catch (caught) {
        return failure(caught, "ci.removeFailed");
    }
}
