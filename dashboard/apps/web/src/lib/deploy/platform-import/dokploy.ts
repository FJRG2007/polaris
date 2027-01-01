/**
 * Dokploy, by its API (`openapi.json` in Dokploy/dokploy; the fields are the
 * columns in `packages/server/src/db/schema`). The project list names what there
 * is, and each thing is then asked for on its own.
 */

import { z } from "zod";
import { parseDotEnv } from "../dotenv";
import type { ManagedEngine } from "@polaris/core";
import { count, platformClient, rows, text, type ClientOptions } from "./http";
import * as plan from "./plan";

const ENGINES = {
    postgres: { engine: "postgres", port: 5432 },
    mysql: { engine: "mysql", port: 3306 },
    mariadb: { engine: "mariadb", port: 3306 },
    mongo: { engine: "mongo", port: 27017 },
    redis: { engine: "redis", port: 6379 }
} as const satisfies Record<string, { engine: ManagedEngine; port: number }>;
type EngineKey = keyof typeof ENGINES;
const ENGINE_KEYS = Object.keys(ENGINES) as EngineKey[];

const stub = z.record(z.unknown());
const environment = z.object({
    environmentId: z.string().nullish(),
    name: z.string(),
    applications: rows(z.object({ applicationId: z.string() })),
    compose: rows(z.object({ composeId: z.string() })),
    postgres: rows(stub),
    mysql: rows(stub),
    mariadb: rows(stub),
    mongo: rows(stub),
    redis: rows(stub),
    libsql: rows(stub)
});
const project = z.object({ projectId: z.string(), name: z.string(), environments: rows(environment) }).and(
    // Before environments existed, a project held its services itself.
    environment.omit({ name: true, environmentId: true }).partial()
);
const domain = z.object({ host: text, port: count, serviceName: text });
const mount = z.object({ type: text, hostPath: text, volumeName: text, mountPath: text, content: text });
const shared = z
    .object({ env: text, project: z.object({ env: text }).nullish() })
    .nullish()
    .catch(null);
const source = {
    name: z.string(),
    appName: text,
    env: text,
    environment: shared,
    sourceType: text,
    repository: text,
    owner: text,
    branch: text,
    gitlabPathNamespace: text,
    gitlabOwner: text,
    gitlabRepository: text,
    gitlabBranch: text,
    gitlab: z.object({ gitlabUrl: text }).nullish().catch(null),
    giteaOwner: text,
    giteaRepository: text,
    giteaBranch: text,
    gitea: z.object({ giteaUrl: text }).nullish().catch(null),
    bitbucketOwner: text,
    bitbucketRepository: text,
    bitbucketRepositorySlug: text,
    bitbucketBranch: text,
    customGitUrl: text,
    customGitBranch: text,
    domains: rows(domain),
    mounts: rows(mount)
};
const application = z.object({
    ...source,
    dockerImage: text,
    buildType: text,
    dockerfile: text,
    dockerBuildStage: text,
    buildPath: text,
    gitlabBuildPath: text,
    giteaBuildPath: text,
    bitbucketBuildPath: text,
    customGitBuildPath: text,
    command: text,
    args: z.array(z.string()).nullish().catch(null),
    memoryLimit: count,
    cpuLimit: count,
    replicas: count,
    ports: rows(z.object({ targetPort: count, protocol: text }))
});
const compose = z.object({ ...source, composeFile: text, composePath: text });
const database = z.object({
    name: z.string(),
    appName: text,
    dockerImage: text,
    databaseName: text,
    databaseUser: text,
    databasePassword: text,
    externalPort: count,
    server: z.object({ ipAddress: text }).nullish().catch(null)
});

type Source = z.output<typeof compose>;

/** Variables as the panel resolves them: `${{project.X}}`, `${{environment.X}}`
 *  and, for one of its own, `${{X}}`. */
export function variablesOf(own: string | null, around: z.output<typeof shared>): Record<string, string> {
    const read = (value: string | null | undefined) =>
        Object.fromEntries(parseDotEnv(value ?? "", { escapes: true }).map((pair) => [pair.key, pair.value]));
    const project = read(around?.project?.env);
    const environment = read(around?.env);
    const mine = read(own);
    const fill = (value: string, self: boolean): string =>
        value.replace(/\$\{\{\s*(?:(project|environment)\.)?([\w.-]+)\s*\}\}/g, (all, from: string | undefined, key: string) => {
            const at = from === "project" ? project : from === "environment" ? environment : self ? mine : {};
            return Object.hasOwn(at, key) ? (at[key] as string) : all;
        });
    for (const key of Object.keys(environment)) environment[key] = fill(environment[key] as string, false);
    return Object.fromEntries(Object.entries(mine).map(([key, value]) => [key, fill(fill(value, true), false)]));
}

function repositoryOf(row: Source): { url: string; branch: string } | null {
    const at = (url: string | null, branch: string | null) => (url ? { url, branch: branch || "main" } : null);
    const pair = (owner: string | null, name: string | null) => (owner && name ? `${owner}/${name}` : null);
    switch (row.sourceType) {
        case "github":
            return at(plan.repositoryAddress(pair(row.owner, row.repository)), row.branch);
        case "gitlab":
            return at(
                plan.repositoryAddress(
                    row.gitlabPathNamespace ?? pair(row.gitlabOwner, row.gitlabRepository),
                    row.gitlab?.gitlabUrl || "https://gitlab.com"
                ),
                row.gitlabBranch
            );
        case "gitea":
            return at(
                row.gitea?.giteaUrl
                    ? plan.repositoryAddress(pair(row.giteaOwner, row.giteaRepository), row.gitea.giteaUrl)
                    : null,
                row.giteaBranch
            );
        case "bitbucket":
            return at(
                plan.repositoryAddress(
                    pair(row.bitbucketOwner, row.bitbucketRepositorySlug || row.bitbucketRepository),
                    "https://bitbucket.org"
                ),
                row.bitbucketBranch
            );
        case "git":
            return at(plan.repositoryAddress(row.customGitUrl), row.customGitBranch);
        default:
            return null;
    }
}

function codeOf(row: z.output<typeof application>): plan.CodeSource | null {
    const from = repositoryOf({ ...row, composeFile: null, composePath: null });
    if (!from) return null;
    const folder = {
        gitlab: row.gitlabBuildPath,
        gitea: row.giteaBuildPath,
        bitbucket: row.bitbucketBuildPath,
        git: row.customGitBuildPath
    }[row.sourceType ?? ""];
    return {
        ...from,
        directory: plan.folderOf(folder === undefined ? row.buildPath : folder),
        dockerfile: row.buildType === "dockerfile" ? plan.folderOf(row.dockerfile) || "Dockerfile" : null,
        ...(row.dockerBuildStage ? { target: row.dockerBuildStage } : {})
    };
}

export async function readDokploy(
    base: string,
    key: string,
    values: Readonly<Record<string, string>>,
    reach: Pick<ClientOptions, "allowPrivate">
): Promise<plan.PlatformPlan> {
    const client = platformClient(`${base}/api`, { ...reach, headers: { "x-api-key": key } });
    const projects = await client.get("/project.all", rows(project));
    const host = new URL(base).hostname;
    const one = (path: string, id: string) => `${path}.one?${path.slice(1)}Id=${encodeURIComponent(id)}`;

    const readOne = async (entry: Omit<z.output<typeof environment>, "environmentId">) => {
        const parts: plan.Part[] = [];
        const composes: plan.ComposePart[] = [];
        const databases: plan.PlatformDatabase[] = [];
        const left: plan.Left[] = [];
        await Promise.all([
            ...entry.applications.map(async ({ applicationId }) => {
                const row = await client.maybe(one("/application", applicationId), application);
                if (!row) return;
                const image = row.sourceType === "docker" ? row.dockerImage : null;
                const code = image ? null : codeOf(row);
                if (!image && !code)
                    return left.push({
                        name: row.name,
                        reason: row.sourceType === "drop" ? "builtThere" : "noSource",
                        detail: ""
                    });
                const port = row.domains.find((entry) => entry.port)?.port ?? null;
                parts.push({
                    id: applicationId,
                    name: row.name,
                    compose: {
                        ...(image ? { image } : {}),
                        expose: [...(port ? [port] : []), ...row.ports.flatMap((entry) => entry.targetPort ?? [])],
                        volumes: row.mounts.flatMap((entry) =>
                            entry.type === "file" || !entry.mountPath
                                ? []
                                : [`${(entry.type === "bind" ? entry.hostPath : entry.volumeName) ?? ""}:${entry.mountPath}`]
                        ),
                        ...(row.command ? { command: [...row.command.split(/\s+/), ...(row.args ?? [])] } : {}),
                        // Bytes, and billionths of a processor.
                        ...(row.memoryLimit ? { mem_limit: String(row.memoryLimit) } : {}),
                        ...(row.cpuLimit ? { cpus: String(row.cpuLimit / 1e9) } : {}),
                        ...(row.replicas && row.replicas > 1 ? { deploy: { replicas: row.replicas } } : {})
                    },
                    variables: variablesOf(row.env, row.environment),
                    files: row.mounts.flatMap((entry) =>
                        entry.type === "file" && entry.mountPath
                            ? [{ path: entry.mountPath, content: entry.content ?? "" }]
                            : []
                    ),
                    code,
                    domains: plan.hostnames(row.domains.map((entry) => entry.host)),
                    aliases: row.appName ? [row.appName] : []
                });
            }),
            ...entry.compose.map(async ({ composeId }) => {
                const row = await client.maybe(one("/compose", composeId), compose);
                if (!row) return;
                const from = repositoryOf(row);
                if (!row.composeFile?.trim())
                    return left.push({ name: row.name, reason: "composeInRepository", detail: from?.url ?? "" });
                composes.push({
                    id: composeId,
                    name: row.name,
                    text: row.composeFile,
                    values: variablesOf(row.env, row.environment),
                    repository: from
                        ? { ...from, directory: plan.folderOf((row.composePath ?? "").replace(/[^/]*$/, "")) }
                        : null,
                    domains: row.domains.reduce<Record<string, string[]>>((all, entry) => {
                        const name = entry.serviceName ?? "";
                        return { ...all, [name]: [...(all[name] ?? []), ...plan.hostnames([entry.host])] };
                    }, {}),
                    aliases: (name) => (row.appName ? [`${row.appName}-${name}`, `${row.appName}-${name}-1`] : [])
                });
            }),
            ...ENGINE_KEYS.flatMap((kind) =>
                entry[kind].map(async (found) => {
                    const id = found[`${kind}Id`];
                    if (typeof id !== "string") return;
                    const row = await client.maybe(one(`/${kind}`, id), database);
                    if (!row) return;
                    const { engine, port } = ENGINES[kind];
                    const own = {
                        username: engine === "redis" ? null : row.databaseUser,
                        password: row.databasePassword,
                        database: engine === "redis" ? null : row.databaseName
                    };
                    databases.push({
                        id,
                        name: row.name,
                        engine,
                        version: plan.versionOf(row.dockerImage),
                        ...own,
                        port,
                        url: row.externalPort
                            ? plan.connectionUrl(engine, {
                                  ...own,
                                  host: row.server?.ipAddress || host,
                                  port: row.externalPort
                              })
                            : null,
                        aliases: row.appName ? [row.appName] : [],
                        group: null,
                        groupAliases: []
                    });
                })
            )
        ]);
        for (const found of entry.libsql)
            left.push({ name: String(found.name ?? "libsql"), reason: "engine", detail: "libSQL" });
        return { name: entry.name, parts, composes, databases, left };
    };

    const none = {
        applications: [],
        compose: [],
        postgres: [],
        mysql: [],
        mariadb: [],
        mongo: [],
        redis: [],
        libsql: []
    };
    return plan.readPlan(
        await Promise.all(
            projects.map(async (row) => ({
                id: row.projectId,
                name: row.name,
                environments: await Promise.all(
                    (row.environments.length > 0
                        ? row.environments
                        : [{ ...none, ...row, name: "production" }]
                    ).map(readOne)
                )
            }))
        ),
        values
    );
}
