/**
 * The feature flags of a project: what its apps can be told while they run.
 *
 * A flag is kept whole, every environment of it in one definition, so one write
 * is one change and nothing is ever read half changed. What an app is answered is
 * in `app-flag-serve.ts`.
 */

import * as core from "@polaris/core";
import { randomBytes } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";

export interface AppFlagView {
    readonly id: string;
    readonly key: string;
    readonly description: string;
    readonly clientVisible: boolean;
    readonly definition: core.FlagDefinition;
    readonly revision: number;
    /** When an app last asked for it, to the nearest few minutes. */
    readonly lastReadAt: string | null;
    readonly updatedAt: string;
}

export type AppFlagErrorCode = "notFound" | "limit" | "taken" | "changed";
export class AppFlagError extends Error {
    constructor(readonly code: AppFlagErrorCode) {
        super(code);
        this.name = "AppFlagError";
    }
}

const FIELDS = {
    id: true,
    key: true,
    description: true,
    clientVisible: true,
    definition: true,
    revision: true,
    lastReadAt: true,
    updatedAt: true
} as const;

type FlagRow = Prisma.AppFlagGetPayload<{ select: typeof FIELDS }>;

/** A stored definition, or null when it is not one this build can read. */
export function definitionOf(text: string): core.FlagDefinition | null {
    try {
        const parsed = core.flagDefinitionSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function toView(row: FlagRow): AppFlagView | null {
    const definition = definitionOf(row.definition);
    return (
        definition && {
            ...row,
            definition,
            lastReadAt: row.lastReadAt?.toISOString() ?? null,
            updatedAt: row.updatedAt.toISOString()
        }
    );
}

export async function listAppFlags(projectId: string): Promise<AppFlagView[]> {
    const rows = await prisma.appFlag.findMany({
        where: { projectId },
        orderBy: { key: "asc" },
        take: core.MAX_APP_FLAGS,
        select: FIELDS
    });
    return rows.flatMap((row) => toView(row) ?? []);
}

const isTaken = (caught: unknown) =>
    caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002";

/** A definition without the environments the project no longer has. */
async function pruned(
    projectId: string,
    definition: core.FlagDefinition
): Promise<core.FlagDefinition> {
    const ids = Object.keys(definition.environments);
    if (ids.length === 0) return definition;
    const own = await prisma.environment.findMany({
        where: { projectId, id: { in: ids } },
        select: { id: true }
    });
    const kept = new Set(own.map((environment) => environment.id));
    const environments = Object.entries(definition.environments).filter(([id]) => kept.has(id));
    return { ...definition, environments: Object.fromEntries(environments) };
}

/**
 * Add a flag, or change one. Its key and its type never change once it exists:
 * they are written in the app's code.
 */
export async function saveAppFlag(input: core.AppFlagInput): Promise<AppFlagView> {
    const { projectId, id, description, clientVisible } = input;
    const definition = await pruned(projectId, input.definition);
    const data = { description, clientVisible, definition: JSON.stringify(definition) };
    if (!id) {
        if ((await prisma.appFlag.count({ where: { projectId } })) >= core.MAX_APP_FLAGS)
            throw new AppFlagError("limit");
        try {
            const row = await prisma.appFlag.create({
                data: { ...data, projectId, key: input.key, salt: randomBytes(12).toString("hex") },
                select: FIELDS
            });
            return toView(row)!;
        } catch (caught) {
            if (isTaken(caught)) throw new AppFlagError("taken");
            throw caught;
        }
    }
    const before = await prisma.appFlag.findFirst({ where: { id, projectId }, select: FIELDS });
    if (!before) throw new AppFlagError("notFound");
    if (definitionOf(before.definition)?.type !== definition.type) throw new AppFlagError("changed");
    const { count } = await prisma.appFlag.updateMany({
        where: { id, projectId, revision: input.revision ?? before.revision },
        data: { ...data, revision: { increment: 1 } }
    });
    if (count === 0) throw new AppFlagError("changed");
    const row = await prisma.appFlag.findUniqueOrThrow({ where: { id }, select: FIELDS });
    return toView(row)!;
}

/** Turn a flag on or off, in one environment or in all of them. */
export async function switchAppFlag(
    projectId: string,
    id: string,
    environmentId: string | null,
    enabled: boolean
): Promise<AppFlagView> {
    if (environmentId) {
        const where = { id: environmentId, projectId };
        if (!(await prisma.environment.findFirst({ where, select: { id: true } })))
            throw new AppFlagError("notFound");
    }
    // Read again when somebody else wrote meanwhile: a switch is what is reached
    // for in a hurry, and it only ever changes the one thing.
    for (let attempt = 0; attempt < 5; attempt++) {
        const before = await prisma.appFlag.findFirst({ where: { id, projectId }, select: FIELDS });
        const definition = before && definitionOf(before.definition);
        if (!before || !definition) throw new AppFlagError("notFound");
        const { count } = await prisma.appFlag.updateMany({
            where: { id, projectId, revision: before.revision },
            data: {
                definition: JSON.stringify(core.flagSwitched(definition, environmentId, enabled)),
                revision: { increment: 1 }
            }
        });
        if (count === 0) continue;
        const row = await prisma.appFlag.findUniqueOrThrow({ where: { id }, select: FIELDS });
        return toView(row)!;
    }
    throw new AppFlagError("changed");
}

export async function deleteAppFlag(projectId: string, id: string): Promise<void> {
    const { count } = await prisma.appFlag.deleteMany({ where: { id, projectId } });
    if (count === 0) throw new AppFlagError("notFound");
}
