/**
 * A person's CI provider accounts and groups. Every read and write is held to the
 * owner: a backend spends its owner's minutes.
 *
 * Server-only.
 */

import { z } from "zod";
import { randomBytes } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { prisma, type Prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { runnerApiToken } from "@/lib/github-runners";
import { readCredential } from "@/lib/connections/store";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import {
    CI_BACKENDS_MOST,
    CI_GROUPS_MOST,
    CI_GROUP_MODES,
    CI_PROVIDERS,
    cloudRunnerConfigSchema,
    CLOUD_VM_DEFAULTS,
    ciMembersSchema,
    parseBackendConfig,
    type CiAccountProvider,
    type CiBackendConfig,
    type CiFailure,
    type CiGroupInput,
    type CiGroupMember,
    type CiGroupMode,
    type CiProvider,
    type CloudRunnerConfig
} from "@polaris/core";
import { CiProviderError } from "./http";
import { appRunnerCompute } from "@/lib/app-extensions/registry";
import { cloudCapped, cloudCompute, cloudUsage, sweepCloudBackend } from "./cloud";
import type { CiDriver } from "./driver";
import { githubMinutes } from "./github-usage";
import { circleciDriver } from "./circleci";
import { buildkiteDriver } from "./buildkite";

export function driverFor(provider: CiProvider): CiDriver<CiBackendConfig> {
    return (provider === "circleci" ? circleciDriver : buildkiteDriver) as unknown as CiDriver<CiBackendConfig>;
}

/** How a rented-machine account stands this month. */
export interface CloudAccountState {
    /** The provider's own name. */
    service: string;
    config: CloudRunnerConfig | null;
    running: number;
    spent: number;
    currency: string | null;
    capped: boolean;
}

/** An account linked under Account > Connections, with how Runners uses it. */
export interface CiAccountView {
    connectionId: string;
    provider: CiAccountProvider;
    label: string;
    /** Set on a cloud account, whose `connectionId` is the cloud account's id. */
    cloud: CloudAccountState | null;
    backend: {
        id: string;
        config: CiBackendConfig | null;
        monthlyMinutes: number | null;
        /** Null when a GitHub account does not share its usage. */
        minutesUsed: number | null;
        ready: boolean;
        cooldownUntil: string | null;
        lastFailure: CiFailure | null;
    } | null;
}

export interface CiGroupView {
    id: string;
    name: string;
    mode: CiGroupMode;
    members: CiGroupMember[];
    poolIds: string[];
}

export function monthStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Minutes each backend has spent this month, every job rounded up as the
 *  providers bill it. */
export async function backendMinutes(backendIds: readonly string[], now = new Date()): Promise<Map<string, number>> {
    const spent = new Map<string, number>();
    if (backendIds.length === 0) return spent;
    const rows = await prisma.runnerJob.findMany({
        where: { backendId: { in: [...backendIds] }, startedAt: { gte: monthStart(now) } },
        select: { backendId: true, startedAt: true, finishedAt: true },
        take: 50_000
    });
    for (const row of rows) {
        const seconds = ((row.finishedAt ?? now).getTime() - row.startedAt.getTime()) / 1000;
        spent.set(row.backendId!, (spent.get(row.backendId!) ?? 0) + Math.max(1, Math.ceil(seconds / 60)));
    }
    return spent;
}

export async function listCiAccounts(ownerId: string): Promise<CiAccountView[]> {
    const rows = await prisma.userConnection.findMany({
        where: { userId: ownerId, provider: { in: [...ACCOUNT_PROVIDERS] } },
        select: { id: true, provider: true, label: true, ciBackend: true },
        orderBy: { linkedAt: "asc" },
        take: CI_BACKENDS_MOST
    });
    const minutes = await backendMinutes(rows.flatMap((row) => row.ciBackend?.id ?? []));
    const hosted = new Map<string, number | null>();
    for (const row of rows) {
        if (row.provider !== "github" || !row.ciBackend) continue;
        const token = await backendToken(row.id).catch(() => null);
        hosted.set(row.id, token ? await githubMinutes(row.label, token) : null);
    }
    const accounts = rows.map((row): CiAccountView => {
        const provider = row.provider as CiProvider | "github";
        const backend = row.ciBackend;
        return {
            connectionId: row.id,
            provider,
            label: row.label,
            cloud: null,
            backend: backend
                ? {
                      id: backend.id,
                      config: provider === "github" ? null : parseBackendConfig(provider, backend.config),
                      monthlyMinutes: backend.monthlyMinutes,
                      minutesUsed:
                          provider === "github" ? (hosted.get(row.id) ?? null) : (minutes.get(backend.id) ?? 0),
                      ready: backend.readyAt !== null,
                      cooldownUntil:
                          backend.cooldownUntil && backend.cooldownUntil.getTime() > Date.now()
                              ? backend.cooldownUntil.toISOString()
                              : null,
                      lastFailure: backend.lastFailure as CiFailure | null
                  }
                : null
        };
    });
    return [...accounts, ...(await listCloudAccounts(ownerId))];
}

/** The cloud accounts this person may rent runner machines at. */
async function listCloudAccounts(ownerId: string): Promise<CiAccountView[]> {
    const compute = await appRunnerCompute();
    if (!compute) return [];
    const [accounts, backends] = await Promise.all([
        compute.accounts(ownerId),
        prisma.ciBackend.findMany({ where: { ownerId, provider: "cloud" }, take: CI_BACKENDS_MOST })
    ]);
    const usage = await cloudUsage(backends, monthStart());
    return accounts.map((account) => {
        const backend = backends.find((entry) => entry.cloudAccountId === account.id);
        const held = backend ? usage.get(backend.id)! : null;
        const config = cloudRunnerConfigSchema.safeParse(backend?.config);
        return {
            connectionId: account.id,
            provider: "cloud",
            label: account.name,
            cloud: {
                service: account.service,
                config: config.success ? config.data : null,
                running: held?.running ?? 0,
                spent: held?.spent ?? 0,
                currency: held?.currency ?? null,
                capped: held && config.success ? cloudCapped(held, config.data) : false
            },
            backend: backend
                ? {
                      id: backend.id,
                      config: null,
                      monthlyMinutes: backend.monthlyMinutes,
                      minutesUsed: held!.minutes,
                      ready: backend.readyAt !== null,
                      cooldownUntil:
                          backend.cooldownUntil && backend.cooldownUntil.getTime() > Date.now()
                              ? backend.cooldownUntil.toISOString()
                              : null,
                      lastFailure: backend.lastFailure as CiFailure | null
                  }
                : null
        };
    });
}

/** Save how a cloud account rents runner machines, after one read at the
 *  provider proves the account answers for that region. */
async function saveCloudBackend(
    ownerId: string,
    accountId: string,
    input: { config: unknown; monthlyMinutes: number | null }
): Promise<{ ready: boolean; error?: string }> {
    const config = cloudRunnerConfigSchema.safeParse(input.config);
    if (!config.success) return { ready: false, error: "invalid" };
    try {
        await (await cloudCompute()).options(ownerId, accountId, config.data.region);
    } catch (caught) {
        return { ready: false, error: caught instanceof Error ? caught.message : "setup" };
    }
    const data = {
        config: config.data as unknown as Prisma.InputJsonValue,
        monthlyMinutes: input.monthlyMinutes ?? CLOUD_VM_DEFAULTS.monthlyMinutes,
        readyAt: new Date(),
        cooldownUntil: null,
        lastFailure: null
    };
    const held = await prisma.ciBackend.findUnique({
        where: { cloudAccountId: accountId },
        select: { ownerId: true }
    });
    // One account serves one person's runners, so its caps are counted once.
    if (held && held.ownerId !== ownerId) return { ready: false, error: "taken" };
    const row = await prisma.ciBackend.upsert({
        where: { cloudAccountId: accountId },
        create: { ownerId, cloudAccountId: accountId, provider: "cloud", ...data },
        update: data,
        select: { id: true }
    });
    await recordAudit({
        actorId: ownerId,
        action: "runner.backend.save",
        targetType: "ciBackend",
        targetId: row.id,
        metadata: { provider: "cloud", region: config.data.region }
    });
    return { ready: true };
}

/** The regions, or a region's sizes, a cloud account can rent from. */
export async function cloudOptions(ownerId: string, accountId: string, region: string | null) {
    return (await cloudCompute()).options(ownerId, accountId, region);
}

const OWN_FILE = "# Written by Polaris.";

/** Write a file into one of the owner's repositories, through the GitHub
 *  connection runners already use. */
async function writeRepoFile(repo: string, branch: string, path: string, content: string): Promise<void> {
    const [owner = "", name = ""] = repo.split("/");
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${path}`;
    const token = await runnerApiToken(owner, name);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
    const held = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, { headers, cache: "no-store" });
    let sha: string | undefined;
    if (held.ok) {
        const body = (await held.json()) as { sha?: string; content?: string };
        const current = Buffer.from(body.content ?? "", "base64").toString("utf8");
        if (current === content) return;
        // Only ever a file Polaris wrote: a repository's own configuration is
        // somebody's pipeline.
        if (!current.startsWith(OWN_FILE)) {
            throw new CiProviderError("setup", null, `${repo} already has its own ${path}. Pick another repository`);
        }
        sha = body.sha;
    }
    const res = await fetch(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
            message: "Set up the Polaris runner pipeline",
            content: Buffer.from(content, "utf8").toString("base64"),
            branch,
            sha
        }),
        cache: "no-store"
    });
    if (!res.ok) throw new CiProviderError("setup", res.status, `GitHub refused to write ${path} in ${repo}`);
}

/** The API token on the linked account. */
export async function backendToken(connectionId: string): Promise<string> {
    const token = (await readCredential(connectionId))?.token;
    if (!token) throw new CiProviderError("credentials", null, "The account has to be linked again");
    return token;
}

export function backendKey(row: {
    encryptedKey: Uint8Array | null;
    keyNonce: Uint8Array | null;
    keyKeyId: string | null;
}): string {
    if (!row.encryptedKey || !row.keyNonce || !row.keyKeyId) {
        throw new CiProviderError("setup", null, "This account has to be set up again");
    }
    return decryptSecret(
        { ciphertext: Buffer.from(row.encryptedKey), nonce: Buffer.from(row.keyNonce), keyId: row.keyKeyId },
        loadEnv().POLARIS_MASTER_KEY
    );
}

const ACCOUNT_PROVIDERS = [...CI_PROVIDERS, "github"] as const;

/** A GitHub account as a group member: nothing to set up at GitHub, only its cap. */
async function saveHosted(
    ownerId: string,
    connectionId: string,
    monthlyMinutes: number | null
): Promise<{ ready: boolean }> {
    const data = { config: {}, monthlyMinutes, readyAt: new Date(), cooldownUntil: null, lastFailure: null };
    const row = await prisma.ciBackend.upsert({
        where: { connectionId },
        create: { ownerId, connectionId, provider: "github", ...data },
        update: data,
        select: { id: true }
    });
    await recordAudit({
        actorId: ownerId,
        action: "runner.backend.save",
        targetType: "ciBackend",
        targetId: row.id,
        metadata: { provider: "github" }
    });
    return { ready: true };
}

/** Save how an account is used and set the provider up for it. The key is new on
 *  every save, so saving again also rotates it. */
export async function saveCiBackend(
    ownerId: string,
    input: { connectionId: string; config: unknown; monthlyMinutes: number | null }
): Promise<{ ready: boolean; error?: string }> {
    const connection = await prisma.userConnection.findFirst({
        where: { id: input.connectionId, userId: ownerId, provider: { in: [...ACCOUNT_PROVIDERS] } },
        select: { id: true, provider: true }
    });
    if (!connection) {
        const cloud = (await (await appRunnerCompute())?.accounts(ownerId))?.some(
            (account) => account.id === input.connectionId
        );
        return cloud ? saveCloudBackend(ownerId, input.connectionId, input) : { ready: false, error: "unknown" };
    }
    if (connection.provider === "github") return saveHosted(ownerId, connection.id, input.monthlyMinutes);
    const provider = connection.provider as CiProvider;
    const config = parseBackendConfig(provider, input.config);
    if (!config) return { ready: false, error: "invalid" };
    // The repository Polaris writes into has to be one its runners already serve.
    const owned = await prisma.runnerPoolTarget.findFirst({
        where: { key: config.repo, pool: { ownerId } },
        select: { id: true }
    });
    if (!owned) return { ready: false, error: "repo" };

    // Two accounts on one project would overwrite each other's key.
    const others = await prisma.ciBackend.findMany({
        where: { ownerId, provider, connectionId: { not: connection.id } },
        select: { config: true },
        take: CI_BACKENDS_MOST
    });
    const place = (value: unknown) => {
        const held = value as Partial<Record<"projectSlug" | "organization" | "clusterId", string>>;
        return held.projectSlug ?? `${held.organization}/${held.clusterId}`;
    };
    if (others.some((other) => place(other.config) === place(config))) return { ready: false, error: "taken" };

    const key = randomBytes(32).toString("base64url");
    const blob = encryptSecret(key, loadEnv().POLARIS_MASTER_KEY);
    const data = {
        config: config as unknown as Prisma.InputJsonValue,
        encryptedKey: blob.ciphertext,
        keyNonce: blob.nonce,
        keyKeyId: blob.keyId,
        monthlyMinutes: input.monthlyMinutes,
        readyAt: null,
        cooldownUntil: null,
        lastFailure: null
    };
    const row = await prisma.ciBackend.upsert({
        where: { connectionId: connection.id },
        create: { ownerId, connectionId: connection.id, provider, ...data },
        update: data,
        select: { id: true }
    });
    await recordAudit({
        actorId: ownerId,
        action: "runner.backend.save",
        targetType: "ciBackend",
        targetId: row.id,
        metadata: { provider, repo: config.repo }
    });

    try {
        const learned = await driverFor(provider).setup({
            token: await backendToken(connection.id),
            config,
            key,
            writeFile: writeRepoFile
        });
        await prisma.ciBackend.update({
            where: { id: row.id },
            data: { config: learned as unknown as Prisma.InputJsonValue, readyAt: new Date() }
        });
        return { ready: true };
    } catch (caught) {
        const failure = caught instanceof CiProviderError ? caught.failure : "setup";
        await prisma.ciBackend.update({ where: { id: row.id }, data: { lastFailure: failure } });
        return { ready: false, error: caught instanceof Error ? caught.message : "setup" };
    }
}

export async function removeCiBackend(ownerId: string, id: string): Promise<boolean> {
    const rented = await prisma.ciBackend.findFirst({ where: { id, ownerId, provider: "cloud" } });
    // Its machines go first: with the row gone nothing would look for them.
    if (rented?.cloudAccountId && !(await sweepCloudBackend(rented, true).catch(() => false))) return false;
    const done = await prisma.ciBackend.deleteMany({ where: { id, ownerId } });
    if (done.count > 0) {
        for (const group of await listCiGroups(ownerId)) {
            const members = group.members.filter((member) => member.kind === "own" || member.id !== id);
            if (members.length === group.members.length) continue;
            // A group left empty falls back to the pool's own machine.
            await prisma.ciBackendGroup.updateMany({
                where: { id: group.id, ownerId },
                data: { members: (members.length > 0 ? members : [{ kind: "own" }]) as Prisma.InputJsonValue }
            });
        }
        await recordAudit({ actorId: ownerId, action: "runner.backend.remove", targetType: "ciBackend", targetId: id });
    }
    return done.count > 0;
}

export async function listCiGroups(ownerId: string): Promise<CiGroupView[]> {
    const rows = await prisma.ciBackendGroup.findMany({
        where: { ownerId },
        select: { id: true, name: true, mode: true, members: true, pools: { select: { id: true } } },
        orderBy: { createdAt: "asc" },
        take: CI_GROUPS_MOST
    });
    return rows.map((row) => {
        const members = ciMembersSchema.safeParse(row.members);
        return {
            id: row.id,
            name: row.name,
            mode: CI_GROUP_MODES.find((entry) => entry === row.mode) ?? "fallback",
            members: members.success ? members.data : [],
            poolIds: row.pools.map((pool) => pool.id)
        };
    });
}

/** Create or change a group. Null when it names a backend that is not the
 *  owner's, or the owner has as many groups as they may. */
export async function saveCiGroup(ownerId: string, id: string | null, input: CiGroupInput): Promise<string | null> {
    const backendIds = input.members.flatMap((member) => (member.kind === "backend" ? [member.id] : []));
    const owned = await prisma.ciBackend.count({ where: { ownerId, id: { in: backendIds } } });
    if (owned !== backendIds.length) return null;
    const data = { name: input.name, mode: input.mode, members: input.members as unknown as Prisma.InputJsonValue };
    let saved = id;
    if (id) {
        const done = await prisma.ciBackendGroup.updateMany({ where: { id, ownerId }, data });
        if (done.count === 0) return null;
    } else {
        if ((await prisma.ciBackendGroup.count({ where: { ownerId } })) >= CI_GROUPS_MOST) return null;
        saved = (await prisma.ciBackendGroup.create({ data: { ownerId, ...data }, select: { id: true } })).id;
    }
    await recordAudit({
        actorId: ownerId,
        action: "runner.group.save",
        targetType: "ciBackendGroup",
        targetId: saved!,
        metadata: { mode: input.mode, members: input.members.length }
    });
    return saved;
}

export async function removeCiGroup(ownerId: string, id: string): Promise<boolean> {
    const done = await prisma.ciBackendGroup.deleteMany({ where: { id, ownerId } });
    if (done.count > 0) {
        await recordAudit({ actorId: ownerId, action: "runner.group.remove", targetType: "ciBackendGroup", targetId: id });
    }
    return done.count > 0;
}

/** Point a pool at a group, or back at its own machine only. */
export async function setPoolGroup(ownerId: string, poolId: string, groupId: string | null): Promise<boolean> {
    if (!z.string().uuid().safeParse(poolId).success) return false;
    if (groupId && !(await prisma.ciBackendGroup.findFirst({ where: { id: groupId, ownerId }, select: { id: true } }))) {
        return false;
    }
    const done = await prisma.runnerPool.updateMany({ where: { id: poolId, ownerId }, data: { backendGroupId: groupId } });
    if (done.count > 0) {
        await recordAudit({
            actorId: ownerId,
            action: "runner.pool.group",
            targetType: "runnerPool",
            targetId: poolId,
            metadata: { group: groupId ?? "none" }
        });
    }
    return done.count > 0;
}

/** The pools and repositories the screen offers. */
export async function listBackendChoices(
    ownerId: string
): Promise<{ pools: Array<{ id: string; name: string; groupId: string | null }>; repos: string[] }> {
    const pools = await prisma.runnerPool.findMany({
        where: { ownerId },
        select: { id: true, name: true, backendGroupId: true, targets: { select: { key: true, repo: true } } },
        orderBy: { createdAt: "asc" }
    });
    const repos = new Set<string>();
    for (const pool of pools) for (const target of pool.targets) if (target.repo) repos.add(target.key);
    return {
        pools: pools.map((pool) => ({ id: pool.id, name: pool.name, groupId: pool.backendGroupId })),
        repos: [...repos].sort()
    };
}
