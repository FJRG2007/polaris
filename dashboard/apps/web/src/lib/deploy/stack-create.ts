/**
 * Creating the services a Compose file describes, and starting them in the order
 * it asks for. The reading is `stack-file.ts`; everything here is an ordinary
 * service being made, so afterwards nothing tells one of these from any other.
 */

import { prisma } from "@polaris/db";
import { linksOfLayout } from "@polaris/deploy";
import { saveServiceFile } from "./service-files";
import { setEnvVars } from "@/lib/env-var-service";
import { parseGithubRepo } from "@/lib/repo-reference";
import { createVolume } from "@/lib/deploy-volume-service";
import { reaches, startOrder, type StackService } from "./stack-file";
import { normalizeBuildOptions, buildOptionsSchema } from "./build-options-schema";
import {
    createApplication,
    deleteApplication,
    deployAndWait,
    saveEnvironmentLayout
} from "@/lib/deploy-service";

export interface CreatedService {
    readonly id: string;
    readonly service: StackService;
}

export interface StackDestination {
    readonly environmentId: string;
    readonly targetId: string;
    readonly ownerId: string;
    readonly repository: {
        readonly url: string;
        readonly branch: string;
        readonly autoDeploy: boolean;
    } | null;
    readonly keepReleases: boolean;
}

/** The names, among these, an environment already uses. */
export async function namesTaken(environmentId: string, names: readonly string[]): Promise<string[]> {
    const where = { environmentId, slug: { in: [...names] } };
    const [applications, databases] = await Promise.all([
        prisma.application.findMany({ where, select: { slug: true } }),
        prisma.managedDatabase.findMany({ where, select: { slug: true } })
    ]);
    return [...new Set([...applications, ...databases].map((row) => row.slug))];
}

/** Where a service's code comes from, as a service stores it. */
function sourceOf(service: StackService, repository: StackDestination["repository"]): ServiceOrigin {
    const run = {
        ...(service.port ? { port: service.port } : {}),
        ...(service.command ? { command: [...service.command] } : {}),
        ...(service.entrypoint ? { entrypoint: [...service.entrypoint] } : {})
    };
    if (!service.build || !repository)
        return { sourceType: "image", sourceConfig: { imageRef: service.image, ...run } };
    const options = buildOptionsSchema.safeParse(
        normalizeBuildOptions({
            targetStage: service.build.target,
            args: Object.entries(service.build.args).map(([key, value]) => ({ key, value }))
        })
    );
    if (!options.success) throw new Error(`${service.key}: its build arguments cannot be used here`);
    return {
        sourceType: "dockerfile",
        sourceConfig: {
            repoUrl: repository.url,
            branch: repository.branch,
            ...(parseGithubRepo(repository.url) ? { provider: "github" } : {}),
            dockerfilePath: service.build.dockerfile,
            ...(service.build.directory ? { rootDirectory: service.build.directory } : {}),
            ...run
        },
        buildConfig: {
            ...(options.data.targetStage ? { targetStage: options.data.targetStage } : {}),
            ...(options.data.args.length > 0
                ? { buildArgs: Object.fromEntries(options.data.args.map((row) => [row.key, row.value])) }
                : {}),
            // The file's build directory is everything its Dockerfile was written
            // to see.
            ...(service.build.directory ? { ownFolder: true } : {})
        }
    };
}

/** Where a service comes from when something other than its own file says so. */
export interface ServiceOrigin {
    readonly sourceType: "image" | "dockerfile" | "nixpacks";
    readonly sourceConfig: Record<string, unknown>;
    readonly buildConfig?: Record<string, unknown>;
}

/** One service, whole or not at all. */
export async function createService(
    service: StackService,
    to: StackDestination,
    origin?: ServiceOrigin
): Promise<string> {
    const fromSource = origin
        ? origin.sourceType !== "image"
        : service.build !== null && to.repository !== null;
    const app = await createApplication(to.ownerId, {
        environmentId: to.environmentId,
        targetId: to.targetId,
        name: service.name,
        ...(origin ?? sourceOf(service, to.repository)),
        autoDeploy: fromSource && Boolean(to.repository?.autoDeploy),
        deployBranch: fromSource ? (to.repository?.branch ?? null) : null,
        keepReleases: to.keepReleases,
        publishPort: false,
        safeHeaders: true,
        ...(service.replicas > 1 && !to.keepReleases ? { replicas: service.replicas } : {})
    });
    try {
        await prisma.application.update({
            where: { id: app.id },
            data: {
                restartPolicy: service.restart.policy,
                restartMaxRetries: service.restart.retries,
                cpuLimit: service.cpuLimit,
                memoryLimitMb: service.memoryLimitMb,
                healthcheck: service.healthcheck ? JSON.stringify(service.healthcheck) : null,
                // A push that touched another service's folder is not a new version
                // of this one.
                ...(fromSource && service.build?.directory
                    ? { watchPaths: `${service.build.directory}/**` }
                    : {})
            }
        });
        for (const volume of service.volumes)
            await createVolume(to.ownerId, { applicationId: app.id, ...volume, kind: "volume" });
        for (const file of service.files)
            await saveServiceFile({ applicationId: app.id, ...file, isSecret: false });
        const saved = await setEnvVars("application", app.id, to.ownerId, [...service.variables]);
        if (saved < service.variables.length)
            throw new Error(`${service.key}: one of its variables has a name that cannot be used here`);
        return app.id;
    } catch (error) {
        await deleteApplication(app.id, to.ownerId).catch(() => undefined);
        throw error;
    }
}

/**
 * Create them all, or none: one that cannot be made takes back the ones made
 * before it, since half of a set that needs each other is only something to
 * clean up by hand.
 */
export async function createStack(
    services: readonly StackService[],
    to: StackDestination
): Promise<CreatedService[]> {
    const created: CreatedService[] = [];
    try {
        for (const service of services) created.push({ id: await createService(service, to), service });
        await linkStack(created, to);
        return created;
    } catch (error) {
        await removeStack(created, to.ownerId);
        throw error;
    }
}

export async function removeStack(created: readonly CreatedService[], ownerId: string): Promise<void> {
    for (const { id } of created) await deleteApplication(id, ownerId).catch(() => undefined);
}

/** Where only linked services see each other, link the ones that call each other. */
async function linkStack(created: readonly CreatedService[], to: StackDestination): Promise<void> {
    const ids = new Map(created.map((entry) => [entry.service.key, entry.id]));
    const all = created.map((entry) => entry.service);
    await linkServices(
        to,
        created.flatMap(({ id, service }) =>
            reaches(service, all).map((key) => ({ source: id, target: ids.get(key) as string }))
        )
    );
}

/** Link these where the environment only lets linked services see each other. */
export async function linkServices(
    to: Pick<StackDestination, "environmentId" | "ownerId">,
    wanted: readonly { readonly source: string; readonly target: string }[]
): Promise<void> {
    const environment = await prisma.environment.findUnique({
        where: { id: to.environmentId },
        select: { networkMode: true, layout: true }
    });
    if (environment?.networkMode !== "links") return;
    if (wanted.length === 0) return;
    let layout: Record<string, unknown> = {};
    try {
        layout = JSON.parse(environment.layout || "{}") as Record<string, unknown>;
    } catch {
        // An unreadable layout holds no links either.
    }
    await saveEnvironmentLayout(
        to.environmentId,
        to.ownerId,
        JSON.stringify({ ...layout, links: [...linksOfLayout(environment.layout), ...wanted] })
    );
}

/** Deploy them, each group once the one it starts after is up. One that fails says
 *  so on its own page, and the rest go on. */
export async function deployStack(
    created: readonly CreatedService[],
    ownerId: string,
    userId: string
): Promise<void> {
    const ids = new Map(created.map((entry) => [entry.service.key, entry.id]));
    for (const group of startOrder(created.map((entry) => entry.service)))
        await Promise.all(
            group.map((service) =>
                deployAndWait(ids.get(service.key) as string, ownerId, userId).catch((error) => {
                    console.error(`polaris: the first deploy of ${ids.get(service.key)} stopped:`, error);
                })
            )
        );
}
