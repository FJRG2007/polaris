"use server";

/**
 * A managed database's upkeep, from its Manage panel: version upgrades now or
 * in a maintenance window, Redis and MongoDB modes, PostgreSQL point-in-time
 * recovery, copying data in, an object store's buckets, and serving a domain
 * through Cloudflare.
 *
 * Every input is parsed against the schema the panel validates with, every
 * call is gated on the project capability that owns the thing it changes, and
 * every change is written to the audit trail through `recordDeployAudit`.
 * Nothing here returns a password or a stored secret; a bucket key's secret is
 * returned once, by the action that makes it.
 */

import { z } from "zod";
import * as cdn from "@/lib/cdn";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { firstIssue, reply } from "./reply";
import * as pitr from "@/lib/database-ops/pitr";
import * as accounts from "@/lib/database-ops/accounts";
import * as tuning from "@/lib/database-ops/tuning";
import { requirePermission } from "@/lib/session";
import type { NamespaceKey } from "@/lib/i18n/types";
import { getTranslations } from "@/lib/i18n/request";
import { DatabaseOperationError } from "@/lib/database-ops/ops";
import { copyInto } from "@/lib/database-ops/copy";
import * as store from "@/lib/object-storage/store";
import * as upgrade from "@/lib/database-ops/upgrade";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as settings from "@/lib/database-ops/settings";
import { databaseMembers } from "@/lib/database-ops/topology";
import { requireDatabaseAccess, requireDomainAccess } from "@/lib/deploy-project-access";
import {
    copyConnections,
    copySources,
    databaseOverview,
    type DatabaseOverview
} from "@/lib/database-ops/overview";

const DEPLOY_PATH = "/apps/deploy";

type Result<T = object> = { error?: string } & Partial<T>;

/** The first issue a schema found, in its own words. */
async function invalid(error: z.ZodError): Promise<{ error: string }> {
    return { error: await firstIssue(error, "common.invalidRequestShort") };
}

/** An error's words for the screen. Refusals are written for it, or give a key
 *  of this catalog; anything else is logged and replaced, since it may name internals. */
async function failure(
    caught: unknown,
    fallback: NamespaceKey<"deployServer">
): Promise<{ error: string }> {
    if (
        caught instanceof Error &&
        !(caught instanceof TypeError) &&
        !caught.name.startsWith("Prisma")
    ) {
        const t = await getTranslations("deployServer");
        if (!t.has(caught.message)) return { error: caught.message };
        const params = caught instanceof DatabaseOperationError ? caught.params : undefined;
        return { error: t(caught.message as NamespaceKey<"deployServer">, params) };
    }
    console.error(`deploy: ${fallback}:`, caught);
    return { error: await reply(fallback) };
}

/** Gate a database change and hand back whose it is. */
async function manage(databaseId: string) {
    const user = await requirePermission("deploy.manage");
    const access = await requireDatabaseAccess(databaseId, user.id, "databases.manage");
    return { userId: user.id, ownerId: access.ownerId, environmentIds: access.environmentIds };
}

async function audit(
    actorId: string,
    action: string,
    databaseId: string,
    metadata?: Record<string, unknown>
) {
    await recordDeployAudit({
        actorId,
        action,
        targetType: "database",
        targetId: databaseId,
        ...(metadata ? { metadata } : {})
    });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function databaseOverviewAction(
    databaseId: string
): Promise<Result<{ overview: DatabaseOverview }>> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const user = await requirePermission("deploy.read");
        const access = await requireDatabaseAccess(parsed.data, user.id, "project.read");
        return { overview: await databaseOverview(parsed.data, access.ownerId) };
    } catch (caught) {
        return failure(caught, "databases.readFailed");
    }
}

/** How each member of a replica set, sharded cluster or primary with read
 *  replicas is doing, read from the members themselves. */
export async function databaseMembersAction(
    databaseId: string
): Promise<Result<{ members: Awaited<ReturnType<typeof databaseMembers>> }>> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const user = await requirePermission("deploy.read");
        const access = await requireDatabaseAccess(parsed.data, user.id, "project.read");
        return { members: await databaseMembers(parsed.data, access.ownerId) };
    } catch (caught) {
        return failure(caught, "databases.membersFailed");
    }
}

export async function copySourcesAction(databaseId: string): Promise<
    Result<{
        sources: Awaited<ReturnType<typeof copySources>>;
        connections: Awaited<ReturnType<typeof copyConnections>>;
    }>
> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, environmentIds } = await manage(parsed.data);
        const [sources, connections] = await Promise.all([
            copySources(parsed.data, ownerId, environmentIds),
            copyConnections(parsed.data, ownerId, userId)
        ]);
        return { sources, connections };
    } catch (caught) {
        return failure(caught, "databases.copySourcesFailed");
    }
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Upgrade now, or schedule it for a maintenance window when `at` is given. */
export async function upgradeDatabaseAction(
    input: z.input<typeof core.databaseUpgradeSchema>
): Promise<Result> {
    const parsed = core.databaseUpgradeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        if (parsed.data.at) {
            await upgrade.scheduleUpgrade(
                parsed.data.databaseId,
                ownerId,
                parsed.data.version,
                new Date(parsed.data.at)
            );
            await audit(userId, "deploy.db.upgrade.schedule", parsed.data.databaseId, {
                version: parsed.data.version,
                at: parsed.data.at
            });
        } else {
            await upgrade.upgradeDatabase(
                parsed.data.databaseId,
                ownerId,
                userId,
                parsed.data.version
            );
            await audit(userId, "deploy.db.upgrade", parsed.data.databaseId, {
                version: parsed.data.version
            });
        }
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.upgradeFailed");
    }
}

export async function cancelUpgradeAction(databaseId: string): Promise<Result> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data);
        await upgrade.cancelScheduledUpgrade(parsed.data, ownerId);
        await audit(userId, "deploy.db.upgrade.cancel", parsed.data);
        return {};
    } catch (caught) {
        return failure(caught, "databases.upgradeCancelFailed");
    }
}

export async function revertUpgradeAction(databaseId: string): Promise<Result> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data);
        await upgrade.revertUpgrade(parsed.data, ownerId, userId);
        await audit(userId, "deploy.db.upgrade.revert", parsed.data);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.revertFailed");
    }
}

// ---------------------------------------------------------------------------
// Engine settings
// ---------------------------------------------------------------------------

export async function setRedisModeAction(
    input: z.input<typeof core.redisModeSchema>
): Promise<Result> {
    const parsed = core.redisModeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        await settings.setRedisMode(parsed.data.databaseId, ownerId, userId, parsed.data);
        await audit(userId, "deploy.db.redis-mode", parsed.data.databaseId, {
            mode: parsed.data.mode,
            maxMemoryMb: parsed.data.maxMemoryMb ?? null
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.persistenceFailed");
    }
}

export async function setMongoReplicaSetAction(
    input: z.input<typeof core.mongoReplicaSetSchema>
): Promise<Result> {
    const parsed = core.mongoReplicaSetSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        await settings.setMongoReplicaSet(
            parsed.data.databaseId,
            ownerId,
            userId,
            parsed.data.enabled
        );
        await audit(userId, "deploy.db.replica-set", parsed.data.databaseId, {
            enabled: parsed.data.enabled
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.replicaSetFailed");
    }
}

const databaseLimitsSchema = core.resourceLimitsSchema.extend({ databaseId: z.string().uuid() });

export async function setDatabaseLimitsAction(
    input: z.input<typeof databaseLimitsSchema>
): Promise<Result> {
    const parsed = databaseLimitsSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const { databaseId, ...limits } = parsed.data;
        await settings.setDatabaseLimits(databaseId, ownerId, userId, limits);
        await audit(userId, "deploy.db.limits", databaseId, limits);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.limitsFailed");
    }
}

// ---------------------------------------------------------------------------
// Point-in-time recovery
// ---------------------------------------------------------------------------

export async function setPitrAction(
    input: z.input<typeof core.pitrSettingsSchema>
): Promise<Result> {
    const parsed = core.pitrSettingsSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        await pitr.setPitr(parsed.data.databaseId, ownerId, userId, parsed.data);
        await audit(userId, "deploy.db.pitr", parsed.data.databaseId, {
            enabled: parsed.data.enabled,
            keepDays: parsed.data.keepDays
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.pitrFailed");
    }
}

export async function recoverDatabaseAction(
    input: z.input<typeof core.pitrRestoreSchema>
): Promise<Result<{ databaseId: string }>> {
    const parsed = core.pitrRestoreSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const created = await pitr.recoverToTime(parsed.data.databaseId, ownerId, userId, {
            target: new Date(parsed.data.target),
            name: parsed.data.name,
            serverId: parsed.data.serverId
        });
        await audit(userId, "deploy.db.recover", created.databaseId, {
            from: parsed.data.databaseId,
            target: parsed.data.target
        });
        revalidatePath(DEPLOY_PATH);
        return { databaseId: created.databaseId };
    } catch (caught) {
        return failure(caught, "databases.recoveryFailed");
    }
}

// ---------------------------------------------------------------------------
// Copying data in
// ---------------------------------------------------------------------------

export async function copyIntoDatabaseAction(
    input: z.input<typeof core.databaseCopySchema>
): Promise<Result> {
    const parsed = core.databaseCopySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        if (parsed.data.fromDatabaseId)
            await requireDatabaseAccess(parsed.data.fromDatabaseId, userId, "databases.manage");
        await copyInto(
            parsed.data.databaseId,
            ownerId,
            userId,
            parsed.data.fromDatabaseId
                ? { fromDatabaseId: parsed.data.fromDatabaseId }
                : parsed.data.fromConnectionId
                  ? { fromConnectionId: parsed.data.fromConnectionId }
                  : { fromUrl: parsed.data.fromUrl ?? "" },
            parsed.data.tables ? { tables: parsed.data.tables } : {}
        );
        // The connection string carries a password: only where the copy came
        // from is recorded, never the string itself.
        await audit(userId, "deploy.db.copy", parsed.data.databaseId, {
            from:
                parsed.data.fromDatabaseId ??
                (parsed.data.fromConnectionId
                    ? `saved connection ${parsed.data.fromConnectionId}`
                    : "connection string"),
            ...(parsed.data.tables
                ? { skipped: parsed.data.tables.skip, emptied: parsed.data.tables.structureOnly }
                : {})
        });
        return {};
    } catch (caught) {
        return failure(caught, "databases.copyFailed");
    }
}

// ---------------------------------------------------------------------------
// Object storage
// ---------------------------------------------------------------------------

/** Gate a bucket change through the store it belongs to. */
async function manageBucket(bucketId: string) {
    const bucket = await store.bucketStore(bucketId);
    return { ...(await manage(bucket.storeId)), storeId: bucket.storeId };
}

export async function listBucketsAction(
    storeId: string
): Promise<Result<Awaited<ReturnType<typeof store.listBuckets>>>> {
    const parsed = z.string().uuid().safeParse(storeId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { ownerId } = await manage(parsed.data);
        return await store.listBuckets(parsed.data, ownerId);
    } catch (caught) {
        return failure(caught, "buckets.listFailed");
    }
}

export async function createBucketAction(
    input: z.input<typeof core.bucketCreateSchema>
): Promise<Result> {
    const parsed = core.bucketCreateSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.storeId);
        await store.createBucket(parsed.data.storeId, ownerId, parsed.data.name);
        await audit(userId, "deploy.bucket.create", parsed.data.storeId, {
            bucket: parsed.data.name
        });
        return {};
    } catch (caught) {
        return failure(caught, "buckets.createFailed");
    }
}

export async function deleteBucketAction(bucketId: string): Promise<Result> {
    const parsed = z.string().uuid().safeParse(bucketId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data);
        await store.deleteBucket(parsed.data, ownerId);
        await audit(userId, "deploy.bucket.delete", storeId, { bucketId: parsed.data });
        return {};
    } catch (caught) {
        return failure(caught, "buckets.removeFailed");
    }
}

export async function createBucketKeyAction(
    input: z.input<typeof core.bucketKeySchema>
): Promise<Result<{ accessKey: string; secretKey: string }>> {
    const parsed = core.bucketKeySchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        const key = await store.createBucketKey(parsed.data.bucketId, ownerId, parsed.data);
        await audit(userId, "deploy.bucket.key.create", storeId, {
            bucketId: parsed.data.bucketId,
            accessKey: key.accessKey,
            access: parsed.data.access
        });
        return { accessKey: key.accessKey, secretKey: key.secretKey };
    } catch (caught) {
        return failure(caught, "buckets.keyCreateFailed");
    }
}

export async function deleteBucketKeyAction(input: {
    bucketId: string;
    keyId: string;
}): Promise<Result> {
    const parsed = z
        .object({ bucketId: z.string().uuid(), keyId: z.string().uuid() })
        .safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        await store.deleteBucketKey(parsed.data.bucketId, parsed.data.keyId, ownerId);
        await audit(userId, "deploy.bucket.key.delete", storeId, { keyId: parsed.data.keyId });
        return {};
    } catch (caught) {
        return failure(caught, "buckets.keyRevokeFailed");
    }
}

export async function setLifecycleRuleAction(
    input: z.input<typeof core.lifecycleRuleSchema>
): Promise<Result> {
    const parsed = core.lifecycleRuleSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        await store.setLifecycleRule(parsed.data.bucketId, ownerId, parsed.data);
        await audit(userId, "deploy.bucket.lifecycle", storeId, parsed.data);
        return {};
    } catch (caught) {
        return failure(caught, "buckets.expirySetFailed");
    }
}

export async function removeLifecycleRuleAction(input: {
    bucketId: string;
    prefix: string;
}): Promise<Result> {
    const parsed = z
        .object({
            bucketId: z.string().uuid(),
            prefix: z.string().refine(core.isObjectPrefix, "issues.notAPrefix")
        })
        .safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        await store.removeLifecycleRule(parsed.data.bucketId, ownerId, parsed.data.prefix);
        await audit(userId, "deploy.bucket.lifecycle.remove", storeId, parsed.data);
        return {};
    } catch (caught) {
        return failure(caught, "buckets.expiryRemoveFailed");
    }
}

export async function presignObjectAction(
    input: z.input<typeof core.presignSchema>
): Promise<Result<{ url: string; expiresAt: string }>> {
    const parsed = core.presignSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        const signed = await store.presignObject(parsed.data.bucketId, ownerId, {
            key: parsed.data.key,
            method: parsed.data.method,
            expiresIn: parsed.data.expiresIn,
            ...(parsed.data.baseUrl ? { baseUrl: parsed.data.baseUrl } : {})
        });
        await audit(userId, "deploy.bucket.presign", storeId, {
            bucketId: parsed.data.bucketId,
            key: parsed.data.key,
            method: parsed.data.method,
            expiresIn: parsed.data.expiresIn
        });
        return signed;
    } catch (caught) {
        return failure(caught, "buckets.signFailed");
    }
}

export async function replicationCandidatesAction(
    bucketId: string
): Promise<Result<{ candidates: Awaited<ReturnType<typeof store.replicationCandidates>> }>> {
    const parsed = z.string().uuid().safeParse(bucketId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { ownerId, environmentIds } = await manageBucket(parsed.data);
        return {
            candidates: await store.replicationCandidates(parsed.data, ownerId, environmentIds)
        };
    } catch (caught) {
        return failure(caught, "buckets.replicaTargetsFailed");
    }
}

export async function setBucketReplicationAction(
    input: z.input<typeof core.bucketReplicationSchema>
): Promise<Result> {
    const parsed = core.bucketReplicationSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId, storeId } = await manageBucket(parsed.data.bucketId);
        // The destination's store is written to as well, so it is gated too.
        if (parsed.data.toBucketId) await manageBucket(parsed.data.toBucketId);
        await store.setReplication(parsed.data.bucketId, ownerId, parsed.data.toBucketId);
        await audit(userId, "deploy.bucket.replication", storeId, parsed.data);
        return {};
    } catch (caught) {
        return failure(caught, "buckets.replicationFailed");
    }
}

// ---------------------------------------------------------------------------
// Cloudflare CDN
// ---------------------------------------------------------------------------

export async function setDomainCdnAction(
    input: z.input<typeof core.domainCdnSchema>
): Promise<Result> {
    const parsed = core.domainCdnSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const user = await requirePermission("deploy.manage");
        const access = await requireDomainAccess(parsed.data.domainId, user.id, "domains.manage");
        await cdn.setDomainCdn(
            parsed.data.domainId,
            {
                ownerId: access.ownerId,
                orgId: access.orgId,
                actorId: user.id,
                isAdmin: user.isAdmin
            },
            parsed.data.enabled
        );
        await recordDeployAudit({
            actorId: user.id,
            action: parsed.data.enabled ? "deploy.domain.cdn.on" : "deploy.domain.cdn.off",
            targetType: "domain",
            targetId: parsed.data.domainId
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "cdn.modeFailed");
    }
}

export async function purgeDomainCacheAction(
    input: z.input<typeof core.cachePurgeSchema>
): Promise<Result> {
    const parsed = core.cachePurgeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const user = await requirePermission("deploy.manage");
        const access = await requireDomainAccess(parsed.data.domainId, user.id, "domains.manage");
        await cdn.purgeDomainCache(
            parsed.data.domainId,
            {
                ownerId: access.ownerId,
                orgId: access.orgId,
                actorId: user.id,
                isAdmin: user.isAdmin
            },
            parsed.data.prefix || undefined
        );
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.domain.cdn.purge",
            targetType: "domain",
            targetId: parsed.data.domainId,
            ...(parsed.data.prefix ? { metadata: { prefix: parsed.data.prefix } } : {})
        });
        return {};
    } catch (caught) {
        return failure(caught, "cdn.purgeFailed");
    }
}

// ---------------------------------------------------------------------------
// Users and connections
// ---------------------------------------------------------------------------

export async function listDatabaseAccountsAction(
    databaseId: string
): Promise<Result<accounts.AccountListing>> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { ownerId } = await manage(parsed.data);
        return await accounts.listAccounts(parsed.data, ownerId);
    } catch (caught) {
        return failure(caught, "databases.accountsFailed");
    }
}

const accountCreateSchema = core.dbAccountCreateSchema.extend({ databaseId: z.string().uuid() });

/** The generated password is in this answer and nowhere else; it is never stored. */
export async function createDatabaseAccountAction(
    input: z.input<typeof accountCreateSchema>
): Promise<Result<{ username: string; password: string }>> {
    const parsed = accountCreateSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const created = await accounts.createAccount(
            parsed.data.databaseId,
            ownerId,
            parsed.data.username
        );
        await audit(userId, "deploy.db.account.create", parsed.data.databaseId, {
            username: created.username
        });
        return created;
    } catch (caught) {
        return failure(caught, "databases.accountFailed");
    }
}

const accountDropSchema = z.object({
    databaseId: z.string().uuid(),
    username: core.dbAccountGrantSchema.shape.username
});

export async function dropDatabaseAccountAction(
    input: z.input<typeof accountDropSchema>
): Promise<Result> {
    const parsed = accountDropSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        await accounts.dropAccount(parsed.data.databaseId, ownerId, parsed.data.username);
        await audit(userId, "deploy.db.account.drop", parsed.data.databaseId, {
            username: parsed.data.username
        });
        return {};
    } catch (caught) {
        return failure(caught, "databases.accountFailed");
    }
}

const accountGrantSchema = core.dbAccountGrantSchema.extend({ databaseId: z.string().uuid() });

export async function grantDatabaseAccountAction(
    input: z.input<typeof accountGrantSchema>
): Promise<Result> {
    const parsed = accountGrantSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const { databaseId, ...grant } = parsed.data;
        await accounts.grantAccount(databaseId, ownerId, grant);
        await audit(userId, "deploy.db.account.grant", databaseId, grant);
        return {};
    } catch (caught) {
        return failure(caught, "databases.accountFailed");
    }
}

const accountRevokeSchema = core.dbAccountRevokeSchema.extend({ databaseId: z.string().uuid() });

export async function revokeDatabaseAccountAction(
    input: z.input<typeof accountRevokeSchema>
): Promise<Result> {
    const parsed = accountRevokeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const { databaseId, ...revoke } = parsed.data;
        await accounts.revokeAccount(databaseId, ownerId, revoke);
        await audit(userId, "deploy.db.account.revoke", databaseId, revoke);
        return {};
    } catch (caught) {
        return failure(caught, "databases.accountFailed");
    }
}

export async function listDatabaseProcessesAction(
    databaseId: string
): Promise<Result<{ processes: Awaited<ReturnType<typeof accounts.listProcesses>> }>> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { ownerId } = await manage(parsed.data);
        return { processes: await accounts.listProcesses(parsed.data, ownerId) };
    } catch (caught) {
        return failure(caught, "databases.processesFailed");
    }
}

const processKillSchema = core.dbProcessKillSchema.extend({ databaseId: z.string().uuid() });

export async function killDatabaseProcessAction(
    input: z.input<typeof processKillSchema>
): Promise<Result> {
    const parsed = processKillSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        await accounts.killProcess(parsed.data.databaseId, ownerId, parsed.data.processId);
        await audit(userId, "deploy.db.process.kill", parsed.data.databaseId, {
            processId: parsed.data.processId
        });
        return {};
    } catch (caught) {
        return failure(caught, "databases.killFailed");
    }
}
// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

export async function databaseTuningAction(
    databaseId: string
): Promise<Result<{ tuning: tuning.TuningView }>> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { ownerId } = await manage(parsed.data);
        return { tuning: await tuning.tuningView(parsed.data, ownerId) };
    } catch (caught) {
        return failure(caught, "databases.readFailed");
    }
}

const queryLimitSchema = z.object({
    databaseId: z.string().uuid(),
    seconds: z.number().refine(core.isQueryLimit)
});

/** How long a query may run before the database stops it. */
export async function setQueryLimitAction(databaseId: string, seconds: number): Promise<Result> {
    const parsed = queryLimitSchema.safeParse({ databaseId, seconds });
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data.databaseId);
        const limit = parsed.data.seconds;
        await tuning.setQueryLimit(parsed.data.databaseId, ownerId, limit);
        await audit(userId, "deploy.db.tuning", parsed.data.databaseId, {
            settings: { statement_timeout: `${limit}s` }
        });
        return {};
    } catch (caught) {
        return failure(caught, "databases.tuningFailed");
    }
}

/** Saves the settings suggested for the database's memory and restarts it. */
export async function applyDatabaseTuningAction(databaseId: string): Promise<Result> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return invalid(parsed.error);
    try {
        const { userId, ownerId } = await manage(parsed.data);
        const applied = await tuning.applyTuning(parsed.data, ownerId);
        await audit(userId, "deploy.db.tuning", parsed.data, {
            settings: Object.fromEntries(applied.map((entry) => [entry.name, entry.value]))
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return failure(caught, "databases.tuningFailed");
    }
}
