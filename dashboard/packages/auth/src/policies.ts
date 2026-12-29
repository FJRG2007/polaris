/**
 * Policies: reusable allow/deny documents bound to principals (users, groups, or
 * roles). A policy's document is a set of statements evaluated by the pure engine
 * in @polaris/core; this module owns persistence and the resolution of which
 * statements apply to a given user. Documents are validated on write AND on read,
 * so a hand-edited or corrupt row can never widen access - it simply contributes
 * no statements.
 */

import { prisma } from "@polaris/db";
import { perRequest } from "./request-cache.js";
import { getUserGroupIds } from "./groups.js";
import {
    POLICY_TEMPLATES,
    POLICY_TEMPLATE_PREFIX,
    policyDocumentSchema,
    policyTemplateDocument,
    policyTemplateName,
    policyTemplateOf,
    policyTemplateStatements,
    type PolicyStatement
} from "@polaris/core";

/** A system template's live statements, or null for an administrator's own policy. */
function templateStatements(name: string): PolicyStatement[] | null {
    const template = policyTemplateOf(name);
    return template ? [...policyTemplateStatements(template)] : null;
}

/** The kinds of principal a policy can attach to. */
export type PrincipalType = "user" | "group" | "role";

/** A policy row summarized for admin listings. */
export interface PolicySummary {
    id: string;
    name: string;
    description: string | null;
    isSystem: boolean;
    attachmentCount: number;
}

/** Validate and store a policy document, returning the parsed statements. */
function serializeDocument(document: unknown): string {
    const parsed = policyDocumentSchema.safeParse(document);
    if (!parsed.success)
        throw new Error(parsed.error.issues[0]?.message ?? "Invalid policy document");
    return JSON.stringify(parsed.data);
}

/** Parse a stored document into statements; any malformed row yields none. */
function parseDocument(raw: string): PolicyStatement[] {
    try {
        const parsed = policyDocumentSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data.statements : [];
    } catch {
        return [];
    }
}

/** Create a policy. Throws on a duplicate name or an invalid document. */
export async function createPolicy(
    name: string,
    description: string | undefined,
    document: unknown
): Promise<{ id: string }> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Enter a policy name");
    if (trimmed.startsWith(POLICY_TEMPLATE_PREFIX))
        throw new Error(`A policy name cannot start with "${POLICY_TEMPLATE_PREFIX}"`);
    return prisma.policy.create({
        data: {
            name: trimmed,
            description: description?.trim() || null,
            document: serializeDocument(document)
        },
        select: { id: true }
    });
}

/** Update a policy's name, description, and/or document. System policies are read-only. */
export async function updatePolicy(
    id: string,
    changes: { name?: string; description?: string | null; document?: unknown }
): Promise<void> {
    const existing = await prisma.policy.findUnique({ where: { id }, select: { isSystem: true } });
    if (!existing || existing.isSystem) throw new Error("Policy not found");
    if (changes.name?.trim().startsWith(POLICY_TEMPLATE_PREFIX)) {
        throw new Error(`A policy name cannot start with "${POLICY_TEMPLATE_PREFIX}"`);
    }
    await prisma.policy.update({
        where: { id },
        data: {
            ...(changes.name !== undefined ? { name: changes.name.trim() } : {}),
            ...(changes.description !== undefined
                ? { description: changes.description?.trim() || null }
                : {}),
            ...(changes.document !== undefined
                ? { document: serializeDocument(changes.document) }
                : {})
        }
    });
}

/** Delete a policy (its attachments cascade). System policies are protected. */
export async function deletePolicy(id: string): Promise<void> {
    const removed = await prisma.policy.deleteMany({ where: { id, isSystem: false } });
    if (removed.count > 0)
        await prisma.resourceScope.deleteMany({
            where: { principalType: "policy", principalId: id }
        });
    if (removed.count > 0)
        await prisma.resourceQuota.deleteMany({
            where: { principalType: "policy", principalId: id }
        });
}

/** All policies with attachment counts, alphabetical. */
export async function listPolicies(): Promise<PolicySummary[]> {
    const rows = await prisma.policy.findMany({
        orderBy: { name: "asc" },
        select: {
            id: true,
            name: true,
            description: true,
            isSystem: true,
            _count: { select: { attachments: true } }
        }
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        isSystem: row.isSystem,
        attachmentCount: row._count.attachments
    }));
}

/** A policy with its raw document and attachments, or null. */
export async function getPolicy(id: string) {
    return prisma.policy.findUnique({
        where: { id },
        select: {
            id: true,
            name: true,
            description: true,
            isSystem: true,
            document: true,
            attachments: { select: { id: true, principalType: true, principalId: true } }
        }
    });
}

/** Bind a policy to a principal. No-op if the binding already exists. */
export async function attachPolicy(
    policyId: string,
    principalType: PrincipalType,
    principalId: string
): Promise<void> {
    await prisma.policyAttachment.upsert({
        where: { policyId_principalType_principalId: { policyId, principalType, principalId } },
        create: { policyId, principalType, principalId },
        update: {}
    });
}

/** Remove a policy binding. Idempotent. */
export async function detachPolicy(
    policyId: string,
    principalType: PrincipalType,
    principalId: string
): Promise<void> {
    await prisma.policyAttachment.deleteMany({ where: { policyId, principalType, principalId } });
}

/**
 * Every principal a user resolves to: themselves, each group they belong to, and
 * each role they hold. Anything that grants by principal - a policy attachment, a
 * Drive ACL, the firewall's require-login list - is answering "does this user match
 * one of these?", and it has to be the same set of three every time or the same
 * grant would mean different things in different places.
 */
export const principalsOfUser = perRequest(async function principalsOfUser(
    userId: string
): Promise<{ principalType: PrincipalType; principalId: string }[]> {
    const [groupIds, roleRows] = await Promise.all([
        getUserGroupIds(userId),
        prisma.userRole.findMany({ where: { userId }, select: { roleId: true } })
    ]);
    return [
        { principalType: "user", principalId: userId },
        ...groupIds.map((id) => ({ principalType: "group" as const, principalId: id })),
        ...roleRows.map((row) => ({ principalType: "role" as const, principalId: row.roleId }))
    ];
});

/**
 * Every policy statement that applies to a user, gathered across the principals
 * they resolve to. This is the set fed to the engine for both global-capability and
 * Drive-resource decisions (the caller supplies the action and resource).
 */
export async function resolvePrincipalPolicyStatements(userId: string): Promise<PolicyStatement[]> {
    return (await resolvePrincipalPolicyStatementsBySource(userId)).flatMap(
        (entry) => entry.statements
    );
}

/** One policy's statements, and which principal brought them. */
export interface SourcedPolicyStatements {
    readonly policyId: string;
    readonly policyName: string;
    readonly principalType: PrincipalType;
    readonly principalId: string;
    readonly statements: PolicyStatement[];
}

/**
 * The same resolution, keeping track of where each statement came from.
 *
 * `resolvePrincipalPolicyStatements` flattens this, and flattening loses the one
 * thing a person looking at somebody's access actually wants: not "they may do
 * this" but "they may do this because of that". Split rather than written twice,
 * so the explanation can never disagree with the decision.
 */
export const resolvePrincipalPolicyStatementsBySource = perRequest(
    async function resolvePrincipalPolicyStatementsBySource(
        userId: string
    ): Promise<SourcedPolicyStatements[]> {
        const principals = await principalsOfUser(userId);

        const attachments = await prisma.policyAttachment.findMany({
            where: { OR: principals },
            select: { policyId: true, principalType: true, principalId: true }
        });
        const policyIds = [...new Set(attachments.map((row) => row.policyId))];
        if (policyIds.length === 0) return [];

        const policies = await prisma.policy.findMany({
            where: { id: { in: policyIds } },
            select: { id: true, name: true, document: true }
        });
        const byId = new Map(policies.map((policy) => [policy.id, policy]));
        return attachments.flatMap((attachment) => {
            const policy = byId.get(attachment.policyId);
            if (!policy) return [];
            return [
                {
                    policyId: policy.id,
                    policyName: policy.name,
                    principalType: attachment.principalType as PrincipalType,
                    principalId: attachment.principalId,
                    // A template applies as it stands now, an installed app's own
                    // writes included, not as it was when the stored copy was written.
                    statements: templateStatements(policy.name) ?? parseDocument(policy.document)
                }
            ];
        });
    }
);

/**
 * Store the ready-made policies, as Polaris currently writes them.
 *
 * Each template is a read-only system policy, created when missing and
 * rewritten when its statements changed in an update - so attaching one is a
 * reference to what Polaris means by it, not a copy that goes stale. A row an
 * administrator made under the reserved prefix before it was reserved is taken
 * over rather than duplicated. Idempotent and cheap when nothing changed: one
 * read, no writes. Returns whether anything was written, so a caller can tell
 * the accounts it reaches.
 */
export async function syncPolicyTemplates(): Promise<boolean> {
    const names = POLICY_TEMPLATES.map((template) => policyTemplateName(template.key));
    const rows = await prisma.policy.findMany({
        where: { name: { in: names } },
        select: { id: true, name: true, document: true, isSystem: true }
    });
    const byName = new Map(rows.map((row) => [row.name, row]));
    let changed = false;
    for (const template of POLICY_TEMPLATES) {
        const name = policyTemplateName(template.key);
        const document = policyTemplateDocument(template);
        const row = byName.get(name);
        if (!row) {
            // Two first visits at once: the unique name lets one of them win.
            const created = await prisma.policy
                .create({ data: { name, document, isSystem: true }, select: { id: true } })
                .catch(() => null);
            changed ||= created !== null;
        } else if (row.document !== document || !row.isSystem) {
            await prisma.policy.update({
                where: { id: row.id },
                data: { document, isSystem: true }
            });
            changed = true;
        }
    }
    return changed;
}
