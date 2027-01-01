/**
 * Variable groups whose values are kept in a secret manager: connecting one, bringing
 * its values over, and keeping them up to date.
 *
 * The values are copied into the group, sealed like any other secret, so a deploy never
 * depends on the manager answering: when it does not, services keep the last values it
 * gave. What it once gave and no longer has is removed from the group; a variable
 * somebody added to the group by hand is never touched, whatever the manager says.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { loadEnv } from "@polaris/config";
import { decryptedValue } from "../env-values";
import { inBatches } from "@/lib/chat/bounded";
import { encryptSecret } from "@polaris/storage";
import { openText, sealText } from "@/lib/tls/managed-certificates";
import { readSource, SecretSourceError } from "./read";
import { redeployLinked } from "../variable-groups";
import * as form from "./form";

const MINUTE = 60_000;
/** How often a source is read, and how often one that refuses is asked again. */
const EVERY_MS = 5 * MINUTE;
const AGAIN_MS = 15 * MINUTE;
/** Values this fresh are what a deploy uses without asking again. */
const FRESH_MS = MINUTE;
/** How long a deploy waits for newer values before it goes on with those it has. */
const DEPLOY_WAIT_MS = 15_000;
const BATCH = 200;
const AT_ONCE = 5;

type Row = NonNullable<Awaited<ReturnType<typeof prisma.variableGroupSource.findUnique>>>;

const names = (stored: string): string[] => {
    try {
        const list: unknown = JSON.parse(stored);
        return Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : [];
    } catch {
        return [];
    }
};

function valuesOf(row: Row): form.SourceValues {
    const all = JSON.parse(openText(row.config) ?? "{}") as Record<string, unknown>;
    const out: form.SourceValues = {};
    for (const field of form.SOURCE_FIELDS) if (typeof all[field] === "string") out[field] = all[field] as string;
    return out;
}

const kindOf = (row: Row): form.SecretSourceKind | null =>
    (form.SECRET_SOURCES as readonly string[]).includes(row.kind) ? (row.kind as form.SecretSourceKind) : null;

function viewOf(row: Row, reader: string): form.SecretSourceView | null {
    const kind = kindOf(row);
    if (!kind) return null;
    const { secret: _secret, ...values } = valuesOf(row);
    return {
        kind,
        values,
        redeploy: row.redeploy,
        mine: row.userId === reader,
        keys: names(row.keys),
        byHand: names(row.byHand),
        unusable: names(row.unusable),
        syncedAt: row.syncedAt?.toISOString() ?? null,
        problem: (form.SOURCE_PROBLEMS as readonly string[]).includes(row.problem ?? "")
            ? (row.problem as form.SourceProblem)
            : null
    };
}

export async function sourceOf(
    groupId: string,
    reader: string
): Promise<form.SecretSourceView | null> {
    const row = await prisma.variableGroupSource.findUnique({ where: { groupId } });
    return row && viewOf(row, reader);
}

export interface Arrived {
    /** Variable name -> value. */
    readonly values: ReadonlyMap<string, string>;
    /** Names whose value no variable can hold. */
    readonly unusable: readonly string[];
}

/** What a source's names and values are as variables. */
export function asVariables(pairs: readonly (readonly [string, string])[]): Arrived {
    const values = new Map<string, string>();
    const unusable = new Set<string>();
    for (const [name, value] of pairs) {
        const key = form.variableName(name);
        if (!key || core.hasControlCharacter(value) || value.length > core.ENV_VALUE_MAX) {
            unusable.add(name.slice(0, 100));
            continue;
        }
        values.set(key, value);
    }
    return { values, unusable: [...unusable].sort() };
}

function sealed(value: string) {
    const blob = encryptSecret(value, loadEnv().POLARIS_MASTER_KEY);
    return {
        isSecret: true,
        value: null,
        generator: null,
        encryptedValue: blob.ciphertext,
        valueNonce: blob.nonce,
        valueKeyId: blob.keyId
    };
}

/**
 * Make the group hold what arrived. One transaction under a lock of the group's own, so
 * two readings at once cannot undo each other. Answers whether anything changed, or null
 * when the source was changed or removed while it was being read.
 */
async function keep(row: Row, arrived: Arrived, now: Date): Promise<boolean | null> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`secret-source:${row.groupId}`}))`;
        const current = await tx.variableGroupSource.findUnique({ where: { groupId: row.groupId } });
        if (!current || current.version !== row.version) return null;
        const managed = new Set(names(current.keys));
        const scope = { scopeType: "group", scopeId: row.groupId };
        const there = new Map((await tx.envVar.findMany({ where: scope })).map((one) => [one.key, one]));
        const byHand: string[] = [];
        const kept: string[] = [];
        let changed = false;
        for (const [key, value] of arrived.values) {
            const held = there.get(key);
            if (held && !managed.has(key)) {
                byHand.push(key);
                continue;
            }
            kept.push(key);
            if (held && held.isSecret && decryptedValue(held) === value) continue;
            changed = true;
            if (held) await tx.envVar.update({ where: { id: held.id }, data: sealed(value) });
            else await tx.envVar.create({ data: { ...scope, key, ...sealed(value) } });
        }
        const gone = [...managed].filter((key) => !arrived.values.has(key) && there.has(key));
        if (gone.length > 0) {
            changed = true;
            await tx.envVar.deleteMany({ where: { ...scope, key: { in: gone } } });
        }
        await tx.variableGroupSource.update({
            where: { groupId: row.groupId },
            data: {
                keys: JSON.stringify(kept.sort()),
                byHand: JSON.stringify(byHand.sort()),
                unusable: JSON.stringify(arrived.unusable),
                syncedAt: now,
                triedAt: now,
                problem: null
            }
        });
        if (changed) await tx.variableGroup.update({ where: { id: row.groupId }, data: { updatedAt: now } });
        return changed;
    }, { timeout: 30_000 });
}

/** Whoever connected it says which addresses may be asked: only an administrator's may
 *  be on the network Polaris is on. Asked each time, since that can be taken away. */
async function mayBePrivate(userId: string | null): Promise<boolean> {
    if (!userId) return false;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    return user?.isAdmin === true;
}

/** Read a source and keep what it says. Answers whether the group changed. */
async function bringOver(row: Row): Promise<{ changed: boolean; problem: form.SourceProblem | null }> {
    const now = new Date();
    let problem: form.SourceProblem;
    try {
        const kind = kindOf(row);
        if (!kind) throw new SecretSourceError("failed");
        const found = await readSource(kind, valuesOf(row), { allowPrivate: await mayBePrivate(row.userId) });
        const arrived = asVariables(found);
        // Nothing at all is far likelier a wrong folder than every value deleted at
        // once, and believing it would take them from every service.
        if (arrived.values.size === 0) throw new SecretSourceError("empty");
        return { changed: (await keep(row, arrived, now)) === true, problem: null };
    } catch (error) {
        if (!(error instanceof SecretSourceError))
            console.error("[secret-sources]", error instanceof Error ? error.message : error);
        problem = error instanceof SecretSourceError ? error.problem : "failed";
    }
    const { count } = await prisma.variableGroupSource.updateMany({
        where: { groupId: row.groupId, version: row.version },
        data: { problem, triedAt: now }
    });
    // Told once, when it stops working; not answering for a moment is not that.
    if (count > 0 && row.syncedAt && problem !== "unreachable" && row.problem !== problem)
        await tell(row).catch((error) => console.error("[secret-sources] telling failed", error));
    return { changed: false, problem };
}

async function tell(row: Row): Promise<void> {
    const group = await prisma.variableGroup.findUnique({
        where: { id: row.groupId },
        select: { name: true, orgId: true, ownerId: true }
    });
    if (!group) return;
    const [{ notify }, { wordsFor }] = await Promise.all([
        import("@/lib/notifications/dispatch"),
        import("@/lib/notifications/notice-words")
    ]);
    const userId = row.userId ?? group.ownerId;
    const t = await wordsFor(userId, "notices");
    await notify({
        userId,
        event: "deploy.secrets",
        title: t("secretSources.title", { name: group.name }),
        body: t("secretSources.body"),
        href: "/apps/deploy",
        shelf: { orgId: group.orgId },
        actionRequired: true,
        metadata: { groupId: row.groupId }
    });
}

/**
 * Restart the running services that use the group, for the people it was asked to do it
 * for: only services the one who connected it may deploy, as pressing the button would.
 */
function restartLinked(row: Row, but?: string): void {
    void (async () => {
        const group = await prisma.variableGroup.findUnique({
            where: { id: row.groupId },
            select: { ownerId: true }
        });
        const actor = await prisma.user.findUnique({
            where: { id: row.userId ?? group?.ownerId },
            select: { id: true, isAdmin: true }
        });
        if (!actor) return;
        const { redeployForEnvScope } = await import("@/lib/deploy-service");
        await redeployLinked(actor, row.groupId, async (applicationId, ownerId) => {
            if (applicationId !== but)
                await redeployForEnvScope("application", applicationId, ownerId, actor.id);
        });
    })().catch((error) => console.error("[secret-sources] restarting failed", error));
}

/**
 * Connect a group to a source, or change the one it has. Read before it is saved, so
 * what is kept is something that works; a field left empty for the secret keeps the one
 * there was, as long as it still goes to the same place.
 */
export async function connectSource(input: {
    readonly groupId: string;
    readonly kind: form.SecretSourceKind;
    readonly values: form.SourceValues;
    readonly redeploy: boolean;
    readonly userId: string;
}): Promise<{ problem: form.SourceProblem } | { source: form.SecretSourceView }> {
    const before = await prisma.variableGroupSource.findUnique({ where: { groupId: input.groupId } });
    const values = form.normalized(input.kind, input.values);
    const had = before && viewOf(before, input.userId);
    const keeping = !values.secret && had !== null && form.keepsSecret(had, input.kind, values);
    if (before && keeping) values.secret = valuesOf(before).secret;
    // Whose reach it has stays with whose secret it is.
    const userId = before && keeping ? before.userId : input.userId;
    if (!values.secret) return { problem: "again" };
    try {
        const found = await readSource(input.kind, values, { allowPrivate: await mayBePrivate(userId) });
        const arrived = asVariables(found);
        if (arrived.values.size === 0) return { problem: "empty" };
        const data = {
            kind: input.kind,
            config: sealText(JSON.stringify(values)),
            redeploy: input.redeploy,
            userId,
            problem: null
        };
        const row = await prisma.variableGroupSource.upsert({
            where: { groupId: input.groupId },
            create: { groupId: input.groupId, ...data },
            update: { ...data, version: { increment: 1 } }
        });
        const changed = (await keep(row, arrived, new Date())) === true;
        if (changed && row.redeploy) restartLinked(row);
        const source = await sourceOf(input.groupId, input.userId);
        return source ? { source } : { problem: "failed" };
    } catch (error) {
        if (error instanceof SecretSourceError) return { problem: error.problem };
        throw error;
    }
}

/** Stop following the source. The values stay, as variables of the group's own. */
export async function disconnectSource(groupId: string): Promise<boolean> {
    return (await prisma.variableGroupSource.deleteMany({ where: { groupId } })).count > 0;
}

/** Read it now, asked by somebody. */
export async function syncSource(
    groupId: string,
    reader: string
): Promise<form.SecretSourceView | null> {
    const row = await prisma.variableGroupSource.findUnique({ where: { groupId } });
    if (!row) return null;
    const { changed } = await bringOver(row);
    if (changed && row.redeploy) restartLinked(row);
    return sourceOf(groupId, reader);
}

/** Every source that is due, a few at a time. */
export async function sweepSecretSources(now = Date.now()): Promise<{ read: number; changed: number; failed: number }> {
    const rows = await prisma.variableGroupSource.findMany({
        where: {
            OR: [
                { triedAt: null },
                { problem: null, triedAt: { lt: new Date(now - EVERY_MS) } },
                { triedAt: { lt: new Date(now - AGAIN_MS) } }
            ]
        },
        orderBy: { triedAt: { sort: "asc", nulls: "first" } },
        take: BATCH
    });
    const result = { read: rows.length, changed: 0, failed: 0 };
    await inBatches(rows, AT_ONCE, async (row) => {
        const { changed, problem } = await bringOver(row);
        if (problem) result.failed += 1;
        if (!changed) return;
        result.changed += 1;
        if (row.redeploy) restartLinked(row);
    });
    return result;
}

/**
 * Bring over newer values just before a service is deployed. Never fails and never holds
 * the deploy for long: without an answer it goes on with the values there are.
 */
export async function refreshForDeploy(applicationId: string): Promise<void> {
    try {
        const rows = await prisma.variableGroupSource.findMany({
            where: {
                group: { links: { some: { applicationId } } },
                OR: [{ triedAt: null }, { triedAt: { lt: new Date(Date.now() - FRESH_MS) } }]
            }
        });
        if (rows.length === 0) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            inBatches(rows, AT_ONCE, async (row) => {
                const { changed } = await bringOver(row);
                // This one is on its way already; the others would not hear of it.
                if (changed && row.redeploy) restartLinked(row, applicationId);
            }),
            new Promise<void>((resolve) => (timer = setTimeout(resolve, DEPLOY_WAIT_MS)))
        ]);
        clearTimeout(timer);
    } catch (error) {
        console.error("[secret-sources] before a deploy:", error instanceof Error ? error.message : error);
    }
}
