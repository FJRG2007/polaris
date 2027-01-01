import type { ServiceKind } from "./deploy-view";
import { parseTags } from "@polaris/core";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import { isInFlightStatus } from "@/lib/deploy/status";
import { capabilitiesFor } from "@/lib/host-capabilities";
import { requirePermission, userHasManage } from "@/lib/session";
import {
    mayCreateProjectIn,
    deployLimit
} from "@/lib/deploy-project-access";
import { getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import { ProjectsGrid, type ProjectCardData } from "./projects-grid";
import { previewsOf } from "@/lib/deploy/page-previews";
import { reviewNetworkIsolation } from "@/lib/deploy/network-isolation";
import { getApplicationDeployStatuses, listProjects } from "@/lib/deploy-service";

export const dynamic = "force-dynamic";

const ONLINE_DB_STATES = new Set(["running", "active", "healthy", "ready"]);

export default async function DeployPage() {
    const user = await requirePermission("deploy.read");
    const [canManage, orgId] = await Promise.all([
        userHasManage(user, "deploy.manage"),
        scopeOrgIdFor(user.id)
    ]);

    // Seed the local target so the first deploy needs no server setup, and report
    // whether the local host can actually build/deploy (full edition + daemon).
    // The shelf that is open decides what is listed: your own services, or the
    // organization's. A project never appears on both. None of the three waits on
    // another.
    const [, caps, projects, isolation] = await Promise.all([
        canManage ? getOrCreateLocalTarget(user.id) : null,
        canManage ? capabilitiesFor("deploy") : null,
        listProjects(user.id, orgId),
        // Only a pointer to Deploy settings, where the offer is made; a failed
        // read simply shows none.
        canManage ? reviewNetworkIsolation(user.id).catch(() => null) : null
    ]);
    const localReady = Boolean(caps?.deploy);

    const shown = projects.map((project) => ({
        project,
        environment:
            project.environments.find((environment) => environment.isDefault) ??
            project.environments[0]
    }));
    // Live status per service, so a card counts what is actually up rather than what
    // has ever been deployed, and can say a build is running before it has a release.
    // The projects Polaris runs for its own apps never reach here: `listProjects`
    // leaves them out.
    const listed = shown.flatMap(({ environment }) => environment?.applications ?? []);
    const [statuses, previews] = await Promise.all([
        getApplicationDeployStatuses(
            listed.map((app) => ({ id: app.id, currentDeploymentId: app.currentDeploymentId }))
        ),
        // Decoration: a card without one is the card there always was.
        previewsOf(listed.map((app) => app.id)).catch(() => new Map<string, number>())
    ]);
    // What a limit forbids is not drawn; the actions refuse it either way.
    const limit = await deployLimit(user.id);
    const cards: ProjectCardData[] = shown.map(({ project, environment }) => {
        const apps = environment?.applications ?? [];
        const databases = environment?.databases ?? [];
        const services: ServiceKind[] = [
            ...apps.map((app): ServiceKind => (app.sourceType === "image" ? "image" : "github")),
            ...databases.map((): ServiceKind => "database")
        ];
        const online =
            apps.filter((app) => ONLINE_DB_STATES.has((statuses[app.id] ?? "").toLowerCase()))
                .length +
            databases.filter((database) => ONLINE_DB_STATES.has(database.status.toLowerCase()))
                .length;
        const pictured = apps.find((app) => previews.has(app.id));
        return {
            id: project.id,
            ...(pictured
                ? { preview: `/api/deploy/apps/${pictured.id}/preview?at=${previews.get(pictured.id)}` }
                : {}),
            manageable: !limit || limit.get(project.id)?.has("manage") === true,
            name: project.name,
            environmentName: environment?.name ?? "production",
            services,
            online,
            deploying:
                apps.filter((app) => isInFlightStatus(statuses[app.id])).length +
                databases.filter((database) => isInFlightStatus(database.status)).length,
            total: apps.length + databases.length,
            tags: parseTags(project.tags),
            serviceTags: [
                ...new Set(
                    project.environments.flatMap((one) =>
                        one.applications.flatMap((app) => parseTags(app.tags))
                    )
                )
            ]
        };
    });

    const canCreateHere =
        canManage && (await mayCreateProjectIn({ id: user.id, isAdmin: user.isAdmin }, orgId));

    return (
        <ProjectsGrid
            projects={cards}
            canManage={canManage}
            localReady={localReady}
            canCreateHere={canCreateHere}
            canAddProject={canManage && !limit}
            isolationOffered={isolation?.capable ? isolation.environments.length : 0}
        />
    );
}
