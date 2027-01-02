/**
 * A person's model groups and what each has used. Every read and write is held
 * to the owner: a group spends its owner's keys.
 *
 * Server-only.
 */

import { z } from "zod";
import { monthStart } from "@/lib/polar/usage";
import { prisma, type Prisma } from "@polaris/db";
import type { PolarProviderOption } from "@/lib/polar/models";
import {
    GROUPS_MOST,
    GROUP_MODES,
    MODEL_GROUP_PROVIDER,
    groupMembersSchema,
    type GroupInput,
    type GroupSpend,
    type ModelGroup
} from "@/lib/polar/groups/shared";

const SELECT = { id: true, name: true, mode: true, members: true, monthlyUsd: true, monthlyTokens: true } as const;

type Row = Omit<ModelGroup, "mode" | "members"> & { mode: string; members: unknown };

/** A stored row, or null when its member list no longer reads. */
function read(row: Row): ModelGroup | null {
    const members = groupMembersSchema.safeParse(row.members);
    if (!members.success) return null;
    const mode = GROUP_MODES.find((entry) => entry === row.mode) ?? "fallback";
    return { ...row, mode, members: members.data };
}

export async function listModelGroups(userId: string): Promise<ModelGroup[]> {
    const rows = await prisma.polarModelGroup.findMany({
        where: { userId },
        select: SELECT,
        orderBy: { createdAt: "asc" },
        take: GROUPS_MOST
    });
    return rows.flatMap((row) => read(row) ?? []);
}

export async function findModelGroup(userId: string, id: string): Promise<ModelGroup | null> {
    if (!z.string().uuid().safeParse(id).success) return null;
    const row = await prisma.polarModelGroup.findFirst({ where: { id, userId }, select: SELECT });
    return row ? read(row) : null;
}

const data = (input: GroupInput) => ({ ...input, members: input.members as Prisma.InputJsonValue });

/** The new group's id, or null when the person has as many as they may. */
export async function createModelGroup(userId: string, input: GroupInput): Promise<string | null> {
    if ((await prisma.polarModelGroup.count({ where: { userId } })) >= GROUPS_MOST) return null;
    const row = await prisma.polarModelGroup.create({ data: { userId, ...data(input) }, select: { id: true } });
    return row.id;
}

export async function updateModelGroup(userId: string, id: string, input: GroupInput): Promise<boolean> {
    const done = await prisma.polarModelGroup.updateMany({ where: { id, userId }, data: data(input) });
    return done.count > 0;
}

export async function deleteModelGroup(userId: string, id: string): Promise<boolean> {
    const done = await prisma.polarModelGroup.deleteMany({ where: { id, userId } });
    return done.count > 0;
}

/** This month's use of one group, from the usage every call records. */
export async function groupSpend(groupId: string, now = new Date()): Promise<GroupSpend> {
    const totals = await prisma.polarUsage.aggregate({
        where: { groupId, createdAt: { gte: monthStart(now) } },
        _sum: { costUsd: true, inputTokens: true, outputTokens: true }
    });
    return {
        usd: totals._sum.costUsd ?? 0,
        tokens: (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0)
    };
}

/** A group as the pickers list it: it takes what any of its members takes. */
export function groupOption(
    group: ModelGroup,
    options: readonly PolarProviderOption[],
    providerName: string
): PolarProviderOption["models"][number] {
    const members = group.members.flatMap(
        (member) =>
            options
                .find((entry) => entry.provider === member.provider)
                ?.models.find((model) => model.model === member.model) ?? []
    );
    return {
        provider: MODEL_GROUP_PROVIDER,
        providerName,
        model: group.id,
        name: group.name,
        reasoning: members.some((model) => model.reasoning),
        attachment: members.some((model) => model.attachment),
        ...(members.some((model) => model.unlisted) ? { unlisted: true as const } : {}),
        // The router passes over a member the call does not fit.
        contextTokens: Math.max(0, ...members.map((model) => model.providerContextTokens ?? model.contextTokens)),
        providerContextTokens: null,
        costInput: null,
        costOutput: null,
        inputs: [...new Set(members.flatMap((model) => model.inputs))],
        releaseDate: null
    };
}

/** `options` and the person's groups, last, as one more provider. */
export async function withModelGroups(
    userId: string,
    options: PolarProviderOption[],
    name = "Model groups"
): Promise<PolarProviderOption[]> {
    const groups = await listModelGroups(userId).catch((error: unknown) => {
        console.error("polar: could not read the model groups", error);
        return [];
    });
    if (groups.length === 0) return options;
    return [
        ...options,
        {
            provider: MODEL_GROUP_PROVIDER,
            name,
            payers: ["own"],
            models: groups.map((group) => groupOption(group, options, name))
        }
    ];
}
