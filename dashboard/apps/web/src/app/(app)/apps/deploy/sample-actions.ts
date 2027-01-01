"use server";

/** A first app to look at: a project with one small service in it, deployed. */

import { reply } from "./reply";
import { prisma } from "@polaris/db";
import { requirePermission } from "@/lib/session";
import { deleteProject } from "@/lib/deploy-service";
import { createApplicationAction, createProjectAction } from "./actions";

/** One page of small tools: useful as it is, no sign-in, nothing to keep. */
const SAMPLE_TEMPLATE = "it-tools";

export async function deploySampleAction(): Promise<{
    error?: string;
    projectId?: string;
    applicationId?: string;
    deploymentId?: string;
}> {
    const user = await requirePermission("deploy.manage");
    const project = await createProjectAction({ name: await reply("project.sampleName") });
    if (!project.id) return { error: project.error ?? (await reply("project.createFailed")) };
    const environment = await prisma.environment.findFirst({
        where: { projectId: project.id, isDefault: true },
        select: { id: true }
    });
    const service = environment
        ? await createApplicationAction({
              environmentId: environment.id,
              name: "",
              templateId: SAMPLE_TEMPLATE
          })
        : { error: await reply("service.createFailed") };
    if (!service.applicationId) {
        // An empty project nobody asked for is not left behind.
        await deleteProject(project.id, user.id).catch((error) =>
            console.error(`[deploy] ${project.id}: the empty sample project stayed`, error)
        );
        return { error: service.error ?? (await reply("service.createFailed")) };
    }
    return {
        projectId: project.id,
        applicationId: service.applicationId,
        deploymentId: "deploymentId" in service ? service.deploymentId : undefined
    };
}
