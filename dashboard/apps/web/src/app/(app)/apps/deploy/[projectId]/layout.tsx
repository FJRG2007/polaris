import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { ProjectShell } from "../project-shell";
import { listProjects, getProject } from "@/lib/deploy-service";
import { polarisProjectIds } from "@/lib/deploy/managed-projects";
import { requirePermission, userHasManage } from "@/lib/session";
import { readerProjectGlance } from "@/lib/deploy/project-glance";
import { listProjectStagedChanges } from "@/lib/deploy-staged-changes";
import {
    accessCan,
    accessInEnvironment,
    requireProjectAccess,
    deployLimit
} from "@/lib/deploy-project-access";

export const dynamic = "force-dynamic";

/**
 * Chrome shared by every screen inside one project: the project and environment
 * switchers in the header, the section rail (Architecture, Observability, Logs,
 * Settings), and the changeset banner.
 *
 * It lives in a layout rather than in each page so switching section keeps the
 * environment you were on and never re-renders the rail - and so the pending
 * changes are counted once for the project instead of once per screen.
 */
export default async function ProjectLayout({
    children,
    params
}: {
    children: ReactNode;
    params: Promise<{ projectId: string }>;
}) {
    const { projectId } = await params;
    const user = await requirePermission("deploy.read");
    const canManage = await userHasManage(user, "deploy.manage");

    const project = await getProject(projectId, user.id);
    if (!project) notFound();
    // A project Polaris runs for one of its apps draws no shell and reads nothing
    // more for an administrator: the page under it sends them to that app's
    // settings, and only the page can see which service the address named.
    if (user.isAdmin && (await polarisProjectIds()).has(project.id)) return children;

    // The switcher in this shell lists the shelf the project itself is on, not
    // whichever one happens to be open: a project reached by link must not offer
    // to jump to services from somewhere else entirely.
    const [projects, staged, glance, access] = await Promise.all([
        listProjects(user.id, project.orgId),
        listProjectStagedChanges(projectId),
        readerProjectGlance(projectId, user.id),
        canManage ? requireProjectAccess(projectId, user.id, "project.read").catch(() => null) : null
    ]);
    // The checks syncEnvironmentAction makes, so the top bar offers a sync
    // exactly between the environments the action would take.
    const syncEnvironmentIds =
        access && accessCan(access, "deploy.run")
            ? project.environments
                  .filter((environment) => accessInEnvironment(access, environment.id))
                  .map((environment) => environment.id)
            : [];

    return (
        <ProjectShell
            project={{
                id: project.id,
                name: project.name,
                environments: project.environments.map((environment) => ({
                    id: environment.id,
                    name: environment.name,
                    isDefault: environment.isDefault
                })),
                glance
            }}
            projects={projects.map((item) => ({ id: item.id, name: item.name }))}
            staged={staged}
            canManage={canManage}
            canAddProject={canManage && !(await deployLimit(user.id))}
            syncEnvironmentIds={syncEnvironmentIds}
        >
            {children}
        </ProjectShell>
    );
}
