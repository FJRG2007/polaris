/**
 * Making what was chosen out of another platform's plan: a project for each of
 * its projects, the databases first with their data, then the services pointed
 * at them.
 *
 * Nothing there is touched. Its services go on answering until the addresses are
 * pointed here, which is the owner's to do. What cannot be brought is a warning
 * beside what was; anything that stops the whole import takes back what it made.
 *
 * Server-only.
 */

import * as plan from "./plan";
import { prisma } from "@polaris/db";
import { slugify } from "@polaris/deploy";
import * as stack from "../stack-create";
import { bringFiles } from "./held-files";
import { rewire, type Move } from "./rewire";
import * as panel from "../panel-import/import";
import { copyInto } from "@/lib/database-ops/copy";
import { databaseCreateSchema } from "@polaris/core";
import * as deployService from "@/lib/deploy-service";
import { repoChoiceRefusal } from "../repository-access";
import * as databaseService from "@/lib/database-service";
import { isDumpableEngine } from "@/lib/backups/sources/databases";
import { NEW_ENVIRONMENT_NETWORK_MODE } from "@/lib/deploy/service-networks";

export interface PlatformChoice {
    /** The ids brought, databases with where their data is copied from. */
    readonly services: ReadonlySet<string>;
    readonly databases: ReadonlyMap<string, string | null>;
    readonly domains: boolean;
}

export interface PlatformImportInput {
    readonly plan: plan.PlatformPlan;
    readonly choice: PlatformChoice;
    readonly ownerId: string;
    readonly orgId: string | null;
    readonly chooser: Parameters<typeof repoChoiceRefusal>[0] & { readonly id: string };
    readonly targetId: string;
}

/** What the result adds to an imported site's: every project it made. */
export interface PlatformImportResult extends panel.CpanelImportResult {
    readonly projects: number;
}

type Warning = PlatformImportResult["warnings"][number];

function originOf(code: plan.CodeSource): stack.ServiceOrigin {
    const github = /^https:\/\/github\.com\//i.test(code.url);
    const built = {
        repoUrl: code.url,
        branch: code.branch,
        ...(github ? { provider: "github" } : {}),
        ...(code.directory ? { rootDirectory: code.directory } : {})
    };
    const commands = {
        ...(code.install ? { installCommand: code.install } : {}),
        ...(code.build ? { buildCommand: code.build } : {}),
        ...(code.start ? { startCommand: code.start } : {})
    };
    return code.dockerfile === null
        ? { sourceType: "nixpacks", sourceConfig: built, buildConfig: { languageImages: true, ...commands } }
        : {
              sourceType: "dockerfile",
              sourceConfig: { ...built, dockerfilePath: code.dockerfile },
              buildConfig: {
                  ...(code.target ? { targetStage: code.target } : {}),
                  ...(code.args && Object.keys(code.args).length > 0 ? { buildArgs: { ...code.args } } : {}),
                  ...(code.directory ? { ownFolder: true } : {})
              }
          };
}

/** What a field of the creation form takes, or nothing where the engine there
 *  allowed what Polaris does not. */
function accepted<K extends "databaseName" | "username" | "password" | "version">(
    key: K,
    value: string | null
): Partial<Record<K, string>> {
    if (value === null) return {};
    const shape = databaseCreateSchema.innerType().shape[key];
    return shape.safeParse(value).success ? ({ [key]: value } as Record<K, string>) : {};
}

/** The names a reader uses for something else in its environment. */
const namesFor = (
    reader: { readonly group: string | null },
    other: Pick<plan.PlatformService, "aliases" | "group" | "groupAliases">
): string[] => [
    ...other.aliases,
    ...(other.group !== null && other.group === reader.group ? other.groupAliases : [])
];

const mentions = (text: string, host: string): boolean =>
    new RegExp(`(^|[^A-Za-z0-9_.-])${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9_-])`, "m").test(text);

/** The port an app is taken to listen on when nothing says. */
const portOf = (service: plan.PlatformService): number => service.port ?? (service.code ? 3000 : 80);

export async function importPlatform(
    input: PlatformImportInput,
    report: panel.ImportReporter = async () => undefined
): Promise<PlatformImportResult> {
    const { choice, ownerId, chooser } = input;
    const projects = input.plan.projects
        .map((project) => ({
            ...project,
            environments: project.environments
                .map((environment) => ({
                    ...environment,
                    services: environment.services.filter((entry) => choice.services.has(entry.id) && !entry.problem),
                    databases: environment.databases.filter((entry) => choice.databases.has(entry.id))
                }))
                .filter((environment) => environment.services.length + environment.databases.length > 0)
        }))
        .filter((project) => project.environments.length > 0);
    const environments = projects.flatMap((project) => project.environments);
    const databaseTotal = environments.reduce((sum, entry) => sum + entry.databases.length, 0);
    const serviceTotal = environments.reduce((sum, entry) => sum + entry.services.length, 0);

    const warnings: Warning[] = [];
    const domains: string[] = [];
    const made: panel.MadeByImport[] = [];
    const starts: (() => Promise<void>)[] = [];
    const refusals = new Map<string, Promise<string | null>>();
    const refused = (url: string) => {
        const asked = refusals.get(url) ?? repoChoiceRefusal(chooser, ownerId, url);
        refusals.set(url, asked);
        return asked;
    };
    let databases = 0;
    let databasesDone = 0;
    let services = 0;
    let servicesDone = 0;
    await report("databases", 0, databaseTotal);
    try {
        for (const project of projects) {
            const own: panel.MadeByImport = {
                projectId: null,
                environments: project.environments.length,
                applications: [],
                databases: []
            };
            made.push(own);
            const created = await panel.createFreshProject(
                ownerId,
                slugify(project.name) ? project.name : "Imported project",
                input.orgId
            );
            own.projectId = created.id;
            for (const [index, environment] of project.environments.entries()) {
                const environmentId = await environmentFor(created, ownerId, environment.name, index);
                const to: stack.StackDestination = {
                    environmentId,
                    targetId: input.targetId,
                    ownerId,
                    repository: null,
                    keepReleases: false
                };

                const moves: { move: Move; of: plan.PlatformDatabase | plan.PlatformService; id: string | null }[] = [];
                for (const database of environment.databases) {
                    await report("databases", databasesDone, databaseTotal);
                    databasesDone += 1;
                    let id: string;
                    try {
                        id = await createDatabase(database, to, own);
                        const failed = await databaseService.deployDatabaseAndWait(id, ownerId, chooser.id);
                        if (failed) throw new Error(failed);
                    } catch (error) {
                        console.error(`platform-import: database ${database.name} was not made:`, error);
                        warnings.push({ code: "databaseFailed", name: database.name });
                        continue;
                    }
                    databases += 1;
                    const connection = await databaseService.databaseConnection(id, ownerId);
                    moves.push({
                        id,
                        of: database,
                        move: {
                            aliases: [],
                            host: connection.host,
                            ports: { [database.port]: connection.port },
                            account: {
                                password: [database.password, connection.password],
                                username: [database.username, connection.username],
                                database: [database.database, connection.database]
                            }
                        }
                    });
                    const url = choice.databases.get(database.id) ?? database.url;
                    const from = url
                        ? { fromUrl: url }
                        : database.held
                          ? { fromContainer: { ...database.held, name: database.name, engine: database.engine } }
                          : null;
                    if (!from || !isDumpableEngine(database.engine)) {
                        warnings.push({ code: "databaseEmpty", name: database.name });
                        continue;
                    }
                    await copyInto(id, ownerId, chooser.id, from, { wait: true }).catch((error: unknown) => {
                        console.error(`platform-import: the data of ${database.name} was not copied:`, error);
                        warnings.push({ code: "dataNotCopied", name: database.name });
                    });
                }

                for (const service of environment.services)
                    moves.push({
                        id: null,
                        of: service,
                        move: { aliases: [], host: slugify(service.name), ports: service.portMap }
                    });

                const kept: stack.CreatedService[] = [];
                // One whose files did not come is not started: it would set itself up
                // as new over the volumes they belong in.
                const without = new Set<string>();
                for (const service of environment.services) {
                    await report("sites", servicesDone, serviceTotal);
                    servicesDone += 1;
                    if (service.code && (await refused(service.code.url))) {
                        warnings.push({ code: "repositoryClosed", name: service.name });
                        continue;
                    }
                    const variables = rewire(
                        service.variables,
                        moves
                            .filter((entry) => entry.of !== service)
                            .map((entry) => ({ ...entry.move, aliases: namesFor(service, entry.of) }))
                            .filter((move) => move.aliases.length > 0)
                    );
                    const id = await stack
                        .createService(
                            { ...service, build: null, variables },
                            to,
                            service.code
                                ? withPort(originOf(service.code), service)
                                : undefined
                        )
                        .catch((error: unknown) => {
                            console.error(`platform-import: service ${service.name} was not made:`, error);
                            warnings.push({ code: "serviceFailed", name: service.name });
                            return null;
                        });
                    if (!id) continue;
                    services += 1;
                    own.applications.push(id);
                    kept.push({ id, service: { ...service, build: null, variables } });
                    const entry = moves.find((move) => move.of === service);
                    if (entry) entry.id = id;
                    if (service.volumes.length > 0 && service.held)
                        await bringFiles(id, ownerId, service.held).catch((error: unknown) => {
                            console.error(`platform-import: the files of ${service.name} were not copied:`, error);
                            warnings.push({ code: "filesNotCopied", name: service.name });
                            without.add(id);
                        });
                    else if (service.volumes.length > 0) warnings.push({ code: "volumesEmpty", name: service.name });
                    if (choice.domains)
                        for (const hostname of service.domains)
                            await deployService
                                .addApplicationDomain(id, ownerId, { hostname, targetPort: portOf(service) })
                                .then((added) => domains.push(added))
                                .catch((error: unknown) => {
                                    console.error(`platform-import: domain ${hostname} was not attached:`, error);
                                    warnings.push({ code: "domainTaken", name: hostname });
                                });
                }

                await stack.linkServices(
                    to,
                    kept.flatMap(({ id, service }) => {
                        const text = [
                            ...service.variables.map((entry) => entry.value),
                            ...(service.command ?? []),
                            ...service.files.map((file) => file.content)
                        ].join("\n");
                        return moves.flatMap((entry) =>
                            entry.id && entry.id !== id && mentions(text, entry.move.host)
                                ? [{ source: id, target: entry.id }]
                                : []
                        );
                    })
                );
                const ready = kept.filter((entry) => !without.has(entry.id));
                starts.push(() => stack.deployStack(ready, ownerId, chooser.id));
            }
        }
    } catch (error) {
        for (const own of made) await panel.rollBackImport(own, ownerId);
        throw error;
    }
    await report("finishing", serviceTotal, serviceTotal);
    // Minutes of building, reported on each service's own page.
    void (async () => {
        for (const start of starts) await start();
    })().catch((error: unknown) => console.error("platform-import: the first deploys stopped:", error));
    return {
        projectId: made[0]?.projectId ?? "",
        projects: made.length,
        services,
        databases,
        domains,
        warnings
    };
}

function withPort(origin: stack.ServiceOrigin, service: plan.PlatformService): stack.ServiceOrigin {
    return {
        ...origin,
        sourceConfig: {
            ...origin.sourceConfig,
            ...(service.port ? { port: service.port } : {}),
            ...(service.command ? { command: [...service.command] } : {}),
            ...(service.entrypoint ? { entrypoint: [...service.entrypoint] } : {})
        }
    };
}

/** The project's first environment takes the first one's name, and the rest are
 *  made beside it. */
async function environmentFor(
    project: { readonly id: string; readonly environments: readonly { readonly id: string }[] },
    ownerId: string,
    name: string,
    index: number
): Promise<string> {
    const slug = slugify(name);
    if (index > 0)
        return (
            await deployService.createEnvironment(
                project.id,
                ownerId,
                slug ? name : `Environment ${index + 1}`,
                null,
                NEW_ENVIRONMENT_NETWORK_MODE
            )
        ).id;
    const id = project.environments[0]?.id;
    if (!id) throw new Error("The new project has no environment");
    if (slug && slug !== "production")
        await prisma.environment.update({ where: { id }, data: { name, slug } });
    return id;
}

async function createDatabase(
    database: plan.PlatformDatabase,
    to: stack.StackDestination,
    own: panel.MadeByImport
): Promise<string> {
    const base = {
        environmentId: to.environmentId,
        targetId: to.targetId,
        name: database.name,
        engine: database.engine,
        privileges: "owner" as const,
        ...accepted("version", database.version)
    };
    // The account it had, so whatever else holds a copy of it goes on working. The
    // superusers are the engine's own, and are left to it.
    const account = {
        ...(database.username && !["root", "postgres"].includes(database.username)
            ? accepted("username", database.username)
            : {}),
        ...accepted("databaseName", database.database),
        ...accepted("password", database.password)
    };
    const wanted = { ...base, ...account };
    const created = await databaseService.createDatabase(
        to.ownerId,
        databaseCreateSchema.safeParse(wanted).success ? wanted : base
    );
    own.databases.push(created.id);
    return created.id;
}
