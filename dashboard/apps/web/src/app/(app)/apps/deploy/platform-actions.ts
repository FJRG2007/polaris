"use server";

/**
 * Bringing what runs on another platform: read it for the form, then make what
 * was chosen. It is read again when importing, so what is made is what is there
 * and not what a browser sent back. The key is used for both and kept by neither.
 */

import { reply } from "./reply";
import { dbEngineLabel } from "@polaris/core";
import { listHosts } from "@/lib/host-service";
import { requirePermission } from "@/lib/session";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import type { StackNote } from "@/lib/deploy/stack-file";
import * as schema from "@/lib/deploy/platform-import/schema";
import { deployLimit, mayCreateProjectIn } from "@/lib/deploy-project-access";
import { isDumpableEngine } from "@/lib/backups/sources/databases";
import { readPlatform } from "@/lib/deploy/platform-import/sources";
import { PlatformRefusal } from "@/lib/deploy/platform-import/http";
import { importPlatform } from "@/lib/deploy/platform-import/create";
import { ImportBusy, startImport } from "@/lib/deploy/panel-import/jobs";
import type { LeftReason, PlatformPlan } from "@/lib/deploy/platform-import/plan";
import { getOrCreateHostTarget, getOrCreateLocalTarget } from "@/lib/deploy-target-service";

/** A service as the form lists it: what it is and will have, no values. */
export interface PlatformServiceView {
    readonly id: string;
    readonly name: string;
    /** The image, or the repository it is built from. */
    readonly from: string;
    readonly port: number | null;
    readonly domains: readonly string[];
    readonly variables: number;
    readonly volumes: number;
    /** Its files are on the same server, and come with it. */
    readonly filesCome: boolean;
    readonly notes: readonly StackNote[];
    readonly problem: "noSource" | "context" | "name" | "command" | "needsRepository" | null;
}

export interface PlatformDatabaseView {
    readonly id: string;
    readonly name: string;
    /** The engine's name and version, as people write them. */
    readonly kind: string;
    readonly engine: string;
    /** `found`: its data is read from where it is; `ask`: a connection string is
     *  needed; `never`: this engine's data is not copied. */
    readonly data: "found" | "ask" | "never";
    /** Other databases in the same engine, which stay there. */
    readonly others: readonly string[];
}

export interface PlatformEnvironmentView {
    readonly name: string;
    readonly services: readonly PlatformServiceView[];
    readonly databases: readonly PlatformDatabaseView[];
    readonly left: readonly { readonly name: string; readonly reason: LeftReason; readonly detail: string }[];
}

export interface PlatformView {
    readonly projects: readonly {
        readonly id: string;
        readonly name: string;
        readonly environments: readonly PlatformEnvironmentView[];
    }[];
    readonly needs: PlatformPlan["needs"];
    readonly valuesHidden: boolean;
}

function viewOf(plan: PlatformPlan): PlatformView {
    return {
        needs: plan.needs,
        valuesHidden: plan.valuesHidden,
        projects: plan.projects.map((project) => ({
            id: project.id,
            name: project.name,
            environments: project.environments.map((environment) => ({
                name: environment.name,
                left: environment.left,
                services: environment.services.map((service) => ({
                    id: service.id,
                    name: service.name,
                    from: service.code?.url.replace(/^https?:\/\//, "") ?? service.image ?? "",
                    port: service.port,
                    domains: service.domains,
                    variables: service.variables.length,
                    volumes: service.volumes.length,
                    filesCome: Boolean(service.held),
                    notes: service.notes,
                    problem: service.problem
                })),
                databases: environment.databases.map((database) => ({
                    id: database.id,
                    name: database.name,
                    kind: [dbEngineLabel(database.engine), database.version].filter(Boolean).join(" "),
                    engine: database.engine,
                    others: database.others ?? [],
                    data: !isDumpableEngine(database.engine)
                        ? "never"
                        : database.url || database.held
                          ? "found"
                          : "ask"
                }))
            }))
        }))
    };
}

async function fieldProblem(issues: readonly { readonly message: string }[]): Promise<string> {
    const code = issues[0]?.message;
    const known = (["address", "key", "file", "repository", "branch"] as const).find((one) => one === code);
    return known ? reply(`platform.field.${known}`) : reply("platform.failed");
}

async function refusalOf(caught: unknown): Promise<string> {
    if (caught instanceof PlatformRefusal) return reply(`platform.refusal.${caught.code}`);
    if (caught instanceof ImportBusy) return reply("platform.busy");
    // Anything else names internals.
    console.error("polaris: another platform could not be read:", caught);
    return reply("platform.failed");
}

export async function readPlatformAction(
    value: unknown
): Promise<{ error?: string; platform?: PlatformView }> {
    const user = await requirePermission("deploy.manage");
    const parsed = schema.readSchema.safeParse(value);
    if (!parsed.success) return { error: await fieldProblem(parsed.error.issues) };
    try {
        return { platform: viewOf(await readPlatform(parsed.data.access, parsed.data.values, user)) };
    } catch (caught) {
        return { error: await refusalOf(caught) };
    }
}

export async function importPlatformAction(value: unknown): Promise<{ error?: string; id?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = schema.importSchema.safeParse(value);
    if (!parsed.success) return { error: await fieldProblem(parsed.error.issues) };
    const { access, values, services, databases, domains } = parsed.data;
    // What already runs on a server stays on it, beside its files.
    const serverId = access.kind === "containers" ? access.serverId : parsed.data.serverId;
    if (services.length + databases.length === 0) return { error: await reply("platform.none") };
    // Projects made now would be outside a limited account's own list.
    if (await deployLimit(user.id)) return { error: await reply("common.accessLimit") };
    try {
        const orgId = await scopeOrgIdFor(user.id);
        if (!(await mayCreateProjectIn({ id: user.id, isAdmin: user.isAdmin }, orgId)))
            return { error: await reply("platform.notAllowed") };
        const host =
            serverId && serverId !== "local"
                ? (await listHosts(user.id)).find((item) => item.id === serverId)
                : null;
        if (host === undefined) return { error: await reply("service.serverNotFound") };
        const plan = await readPlatform(access, values, user);

        const all = plan.projects.flatMap((project) => project.environments);
        const kept = new Map(all.flatMap((entry) => entry.databases).map((entry) => [entry.id, entry]));
        const there = new Set(all.flatMap((entry) => entry.services).map((entry) => entry.id));
        if (services.some((id) => !there.has(id)) || databases.some((entry) => !kept.has(entry.id)))
            return { error: await reply("platform.changed") };
        if (plan.needs.length > 0) return { error: await reply("platform.missing") };
        for (const { id, copyFrom } of databases) {
            const database = kept.get(id);
            if (copyFrom && database && !schema.copyAddress(copyFrom, database.engine))
                return { error: await reply("platform.copyFrom", { name: database.name }) };
        }
        const target = host
            ? await getOrCreateHostTarget(host.id, user.id, host.name)
            : await getOrCreateLocalTarget(user.id);
        return {
            id: await startImport({
                ownerId: user.id,
                orgId,
                actorId: user.id,
                source: access.kind,
                run: (report) =>
                    importPlatform(
                        {
                            plan,
                            choice: {
                                services: new Set(services),
                                databases: new Map(databases.map((entry) => [entry.id, entry.copyFrom || null])),
                                domains
                            },
                            ownerId: user.id,
                            orgId,
                            chooser: { id: user.id, isAdmin: user.isAdmin },
                            targetId: target.id
                        },
                        report
                    )
            })
        };
    } catch (caught) {
        return { error: await refusalOf(caught) };
    }
}
