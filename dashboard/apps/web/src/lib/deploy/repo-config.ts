/**
 * `polaris.yaml` at work: read from the commit on every deploy, before the release is
 * planned, so a service is built and run the way the code being deployed says.
 *
 * What the file sets wins over the screen; what it leaves out is the screen's. Settings
 * are stored as the deploy starts and its scheduled jobs only once the release serves:
 * until then the old release would be running the new one's commands.
 *
 * A file that is there and wrong stops the deploy, naming the line. A repository that
 * cannot be read right now changes nothing: the clone after it says why.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { normalizeRoot } from "@polaris/deploy";
import { repoReaderFor } from "./repository-access";
import { edgeBalancingSchema, parseAppEdgeConfig } from "@polaris/core";
import { serviceCronInputSchema, type ServiceCronInput } from "@polaris/core";
import { listServiceCrons, syncFileJobs } from "./service-cron";
import { REPO_FILE, parseRepoFile, settingsIn, writeRepoFile, type RepoFile } from "./repo-file";

const appliedSchema = z.object({
    sha: z.string().nullable(),
    at: z.string(),
    path: z.string(),
    settings: z.array(z.string())
});
/** The file as it was last applied to a service. */
export type AppliedRepoFile = z.infer<typeof appliedSchema>;

export function appliedFile(stored: string | null): AppliedRepoFile | null {
    if (!stored) return null;
    try {
        return appliedSchema.parse(JSON.parse(stored));
    } catch {
        return null;
    }
}

const SELECT = {
    id: true,
    sourceType: true,
    sourceConfig: true,
    buildConfig: true,
    edgeConfig: true,
    preDeployCommand: true,
    repoFile: true,
    environment: { select: { pullRequest: true } }
} as const;

/** Where the file's names land in the stored build settings. */
const BUILD_KEYS = {
    install: "installCommand",
    command: "buildCommand",
    start: "startCommand",
    output: "outputDirectory"
} as const;

type Json = Record<string, unknown>;

export interface AppliedConfig {
    /** Whether anything the release is planned from moved. */
    readonly changed: boolean;
    /** The jobs to run once this release serves; null leaves them as they are. */
    readonly jobs: readonly ServiceCronInput[] | null;
}

const NOTHING: AppliedConfig = { changed: false, jobs: null };

/** Read the file at the commit about to be deployed and store what it sets. */
export async function applyRepoFile(
    applicationId: string,
    ownerId: string,
    source: { readonly repoUrl: string; readonly ref: string; readonly sha: string | null },
    /** The port the service listens on, which a job that asks for a page dials. */
    port: number
): Promise<AppliedConfig> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: SELECT
    });
    if (!app) return NOTHING;
    const reader = await repoReaderFor(ownerId, source.repoUrl, source.ref).catch(() => null);
    if (!reader) return NOTHING;
    const sourceConfig = JSON.parse(app.sourceConfig) as Json;
    const root = normalizeRoot(
        typeof sourceConfig.rootDirectory === "string" ? sourceConfig.rootDirectory : undefined
    );
    const path = root ? `${root}/${REPO_FILE}` : REPO_FILE;
    const text = await reader.text(path).catch(() => undefined);
    const before = appliedFile(app.repoFile);
    if (text === undefined) {
        // Not there, or not readable: only the list of files tells which, and it is only
        // worth asking for when there is something to let go of.
        if (!before) return NOTHING;
        const tree = await reader.tree().catch(() => new Map());
        if (tree.size === 0 || tree.has(path)) return NOTHING;
        await prisma.application.update({ where: { id: app.id }, data: { repoFile: null } });
        return { changed: false, jobs: before.settings.includes("jobs") ? [] : null };
    }

    const file = parseRepoFile(text, port);
    const data = changesFrom(file, app, sourceConfig);
    const settings = settingsIn(file);
    await prisma.application.update({
        where: { id: app.id },
        data: {
            ...data,
            repoFile: JSON.stringify({
                sha: source.sha,
                at: new Date().toISOString(),
                path,
                settings
            } satisfies AppliedRepoFile)
        }
    });
    // A preview runs beside the real service: its jobs would do the same work twice.
    const jobs =
        app.environment.pullRequest !== null
            ? null
            : (file.jobs ?? (before?.settings.includes("jobs") ? [] : null));
    return { changed: Object.keys(data).length > 0, jobs };
}

/** The columns the file moves, leaving out the ones already as it says. */
function changesFrom(
    file: RepoFile,
    app: {
        readonly sourceType: string;
        readonly buildConfig: string;
        readonly edgeConfig: string | null;
        readonly preDeployCommand: string | null;
    },
    sourceConfig: Json
): Record<string, string> {
    const data: Record<string, string> = {};
    const build = JSON.parse(app.buildConfig) as Json;
    let moved = false;
    for (const [name, key] of Object.entries(BUILD_KEYS)) {
        const said = file.build[name as keyof typeof BUILD_KEYS];
        const value = name === "output" ? normalizeRoot(said) : said;
        if (value && build[key] !== value) {
            build[key] = value;
            moved = true;
        }
    }
    if (moved) data.buildConfig = JSON.stringify(build);
    const { dockerfile } = file.build;
    if (dockerfile && sourceConfig.dockerfilePath !== dockerfile)
        data.sourceConfig = JSON.stringify({ ...sourceConfig, dockerfilePath: dockerfile });
    if (file.before && app.preDeployCommand !== file.before) data.preDeployCommand = file.before;
    if (file.health) {
        const edge = parseAppEdgeConfig(app.edgeConfig);
        // Held to the same rule the Scaling settings apply to a typed one.
        const balancing = edgeBalancingSchema.parse({ ...edge.balancing, healthPath: file.health });
        if (edge.balancing?.healthPath !== balancing.healthPath)
            data.edgeConfig = JSON.stringify({ ...edge, balancing });
    }
    return data;
}

/** The jobs a deployment carries for when it serves, as its row keeps them. */
export function storedJobs(jobs: readonly ServiceCronInput[] | null): string | null {
    return jobs && JSON.stringify(jobs);
}

/** A release just started serving: its file's jobs become the service's. */
export async function promoteFileJobs(applicationId: string, deploymentId: string): Promise<void> {
    const deployment = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { fileJobs: true }
    });
    if (!deployment?.fileJobs) return;
    const jobs = z.array(serviceCronInputSchema).parse(JSON.parse(deployment.fileJobs));
    await syncFileJobs(applicationId, jobs);
}

export interface RepoFileView {
    /** Null until a deploy found one. */
    readonly applied: AppliedRepoFile | null;
    /** Where the next deploy looks for it. */
    readonly path: string;
    /** The file the service's settings of now would be written as. */
    readonly text: string;
}

export async function repoFileView(applicationId: string): Promise<RepoFileView> {
    const [app, jobs] = await Promise.all([
        prisma.application.findUniqueOrThrow({ where: { id: applicationId }, select: SELECT }),
        listServiceCrons(applicationId)
    ]);
    const source = JSON.parse(app.sourceConfig) as Json;
    const build = JSON.parse(app.buildConfig) as Json;
    const text = (value: unknown) =>
        typeof value === "string" && value.trim() ? value.trim() : undefined;
    const root = normalizeRoot(text(source.rootDirectory));
    const dockerfile = app.sourceType === "dockerfile" ? text(source.dockerfilePath) : undefined;
    return {
        applied: appliedFile(app.repoFile),
        path: root ? `${root}/${REPO_FILE}` : REPO_FILE,
        text: writeRepoFile({
            build: {
                install: text(build.installCommand),
                command: text(build.buildCommand),
                start: text(build.startCommand),
                output: text(build.outputDirectory),
                dockerfile: dockerfile === "Dockerfile" ? undefined : dockerfile
            },
            before: app.preDeployCommand,
            health: parseAppEdgeConfig(app.edgeConfig).balancing?.healthPath || undefined,
            jobs
        })
    };
}
