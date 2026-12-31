/**
 * Forge accounts and the pipelines on them. A token, a hook's secret and a
 * pipeline's secrets are sealed with the master key and never leave this side.
 *
 * Server-only.
 */

import * as forge from "./api";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { loadEnv } from "@polaris/config";
import { parse as parseYaml } from "yaml";
import { randomBytes } from "node:crypto";
import { appBaseUrl, publicAppUrl } from "@/lib/domain-service";
import { decryptSecret, encryptSecret } from "@polaris/storage";

export const FORGE_REFUSALS = [
    "address",
    "exists",
    "missing",
    "pool",
    "workflow",
    "trigger",
    "schedule",
    "secrets",
    "unreachable"
] as const;
export type ForgeRefusalCode = (typeof FORGE_REFUSALS)[number];

/** Something the person can act on; the screen words it from the code. */
export class ForgeRefusal extends Error {
    public constructor(public readonly code: ForgeRefusalCode) {
        super(code);
        this.name = "ForgeRefusal";
    }
}

export function seal(value: string): string {
    const blob = encryptSecret(value, loadEnv().POLARIS_MASTER_KEY);
    return JSON.stringify([
        Buffer.from(blob.ciphertext).toString("base64"),
        Buffer.from(blob.nonce).toString("base64"),
        blob.keyId
    ]);
}

export function unseal(sealed: string): string {
    const [ciphertext, nonce, keyId] = JSON.parse(sealed) as [string, string, string];
    return decryptSecret(
        {
            ciphertext: Buffer.from(ciphertext, "base64"),
            nonce: Buffer.from(nonce, "base64"),
            keyId
        },
        loadEnv().POLARIS_MASTER_KEY
    );
}

export function accountAuth(account: {
    kind: string;
    baseUrl: string;
    login: string;
    sealedToken: string;
}): forge.ForgeAuth {
    return {
        kind: account.kind as core.ForgeKind,
        baseUrl: account.baseUrl,
        login: account.login,
        token: unseal(account.sealedToken)
    };
}

/** The pipeline's secrets as name and value, from its `NAME=value` lines. */
export function parseSecretLines(input: string): Record<string, string> {
    const secrets: Record<string, string> = {};
    for (const line of input.split("\n").map((entry) => entry.replace(/\r$/, ""))) {
        if (!line.trim()) continue;
        const at = line.indexOf("=");
        const name = line.slice(0, at).trim();
        const value = line.slice(at + 1);
        if (at < 1 || core.secretKeyRefusal(name) || core.secretValueRefusal(value))
            throw new ForgeRefusal("secrets");
        secrets[name] = value;
    }
    return secrets;
}

export async function connectAccount(
    ownerId: string,
    input: { kind: core.ForgeKind; address: string; token: string; workspace: string }
): Promise<string> {
    const baseUrl = core.forgeAllowsOwnAddress(input.kind)
        ? core.normalizeForgeUrl(input.address || core.FORGE_DEFAULT_URLS[input.kind])
        : core.FORGE_DEFAULT_URLS[input.kind];
    if (!baseUrl) throw new ForgeRefusal("address");
    const login = await forge.whoami({
        kind: input.kind,
        baseUrl,
        token: input.token,
        login: input.workspace
    });
    const key = { ownerId, kind: input.kind, baseUrl, login };
    const sealedToken = seal(input.token);
    // The same identity again is a new token for it.
    const account = await prisma.forgeAccount.upsert({
        where: { ownerId_kind_baseUrl_login: key },
        create: { ...key, sealedToken },
        update: { sealedToken }
    });
    return account.id;
}

async function ownAccount(ownerId: string, id: string) {
    const account = await prisma.forgeAccount.findFirst({ where: { id, ownerId } });
    if (!account) throw new ForgeRefusal("missing");
    return account;
}

export async function removeAccount(ownerId: string, id: string): Promise<void> {
    const account = await ownAccount(ownerId, id);
    const pipelines = await prisma.forgePipeline.findMany({ where: { accountId: id } });
    for (const pipeline of pipelines) {
        if (!pipeline.hookId) continue;
        // Best effort: a revoked token cannot take its own hook away.
        await forge
            .deleteHook(accountAuth(account), pipeline.repo, pipeline.hookId)
            .catch(() => undefined);
    }
    await prisma.forgeAccount.delete({ where: { id } });
}

export async function searchRepos(
    ownerId: string,
    accountId: string,
    search: string
): Promise<forge.ForgeRepo[]> {
    return forge.listRepos(accountAuth(await ownAccount(ownerId, accountId)), search);
}

export interface FileReport extends core.WorkflowReport {
    readonly file: string;
}

/** What each workflow of a repository would and would not do. */
export async function inspectRepo(
    ownerId: string,
    accountId: string,
    repo: string
): Promise<{ defaultBranch: string; files: FileReport[] }> {
    const auth = accountAuth(await ownAccount(ownerId, accountId));
    const { defaultBranch } = await forge.readRepo(auth, repo);
    const found = await forge.readWorkflows(auth, repo, defaultBranch);
    const files = found.map(({ file, text }) => {
        let document: unknown = null;
        try {
            document = parseYaml(text, { maxAliasCount: 50 });
        } catch {
            // Reported as unreadable below.
        }
        return { file, ...core.inspectWorkflow(document) };
    });
    return { defaultBranch, files };
}

/** The next time any schedule trigger is due, or null without one. */
export function nextSchedule(triggers: readonly core.ForgeTrigger[], after: Date): Date | null {
    const due = triggers
        .filter((trigger) => trigger.type === "schedule")
        .flatMap((trigger) => {
            try {
                const next = core.nextCronRun(core.parseCron(trigger.cron ?? ""), after);
                return next ? [next.getTime()] : [];
            } catch {
                throw new ForgeRefusal("schedule");
            }
        });
    return due.length > 0 ? new Date(Math.min(...due)) : null;
}

export interface PipelineInput {
    readonly accountId: string;
    readonly poolId: string;
    readonly repo: string;
    readonly workflow: string | null;
    readonly triggers: readonly core.ForgeTrigger[];
    readonly allowForks: boolean;
    readonly secrets: string;
}

/** Where a forge delivers to. A hosted forge cannot reach a LAN address. */
async function hookUrl(baseUrl: string, pipelineId: string): Promise<string> {
    const hosted = Object.values(core.FORGE_DEFAULT_URLS).includes(baseUrl);
    const base = hosted ? await publicAppUrl() : (await appBaseUrl()).replace(/\/+$/, "");
    if (!base) throw new ForgeRefusal("unreachable");
    return `${base}/api/forges/${pipelineId}/webhook`;
}

export async function addPipeline(ownerId: string, input: PipelineInput): Promise<string> {
    const account = await ownAccount(ownerId, input.accountId);
    const offered = core.forgeTriggers(account.kind as core.ForgeKind);
    if (input.triggers.some((trigger) => !offered.includes(trigger.type)))
        throw new ForgeRefusal("trigger");
    // Contained pools only: a run is a repository's own code.
    const pool = await prisma.runnerPool.findFirst({
        where: { id: input.poolId, ownerId, isolation: "container" }
    });
    if (!pool) throw new ForgeRefusal("pool");
    const secrets = parseSecretLines(input.secrets);
    const nextRunAt = nextSchedule(input.triggers, new Date());
    const { defaultBranch, files } = await inspectRepo(ownerId, account.id, input.repo);
    const chosen = input.workflow ? files.filter((file) => file.file === input.workflow) : files;
    if (chosen.length === 0) throw new ForgeRefusal("workflow");

    const hookKey = randomBytes(32).toString("hex");
    const pipeline = await prisma.forgePipeline.create({
        data: {
            accountId: account.id,
            poolId: pool.id,
            repo: input.repo,
            defaultBranch,
            workflow: input.workflow,
            triggers: [...input.triggers],
            allowForks: input.allowForks,
            sealedSecrets: Object.keys(secrets).length > 0 ? seal(JSON.stringify(secrets)) : null,
            sealedHookKey: seal(hookKey),
            gaps: chosen.map(({ file, gaps }) => ({ file, gaps })),
            labels: [...new Set(chosen.flatMap((file) => file.labels))],
            nextRunAt
        }
    });
    try {
        const url = await hookUrl(account.baseUrl, pipeline.id);
        const hookId = await forge.createHook(accountAuth(account), input.repo, url, hookKey);
        await prisma.forgePipeline.update({ where: { id: pipeline.id }, data: { hookId } });
    } catch (caught) {
        // Without its hook the pipeline would never start, so it is not kept.
        await prisma.forgePipeline.delete({ where: { id: pipeline.id } });
        throw caught;
    }
    return pipeline.id;
}

async function ownPipeline(ownerId: string, id: string) {
    const pipeline = await prisma.forgePipeline.findFirst({
        where: { id, account: { ownerId } },
        include: { account: true }
    });
    if (!pipeline) throw new ForgeRefusal("missing");
    return pipeline;
}

export async function removePipeline(ownerId: string, id: string): Promise<void> {
    const pipeline = await ownPipeline(ownerId, id);
    if (pipeline.hookId) {
        await forge
            .deleteHook(accountAuth(pipeline.account), pipeline.repo, pipeline.hookId)
            .catch(() => undefined);
    }
    await prisma.forgePipeline.delete({ where: { id } });
}

export async function setPipelineEnabled(
    ownerId: string,
    id: string,
    enabled: boolean
): Promise<void> {
    const pipeline = await ownPipeline(ownerId, id);
    const triggers = core.forgeTriggersSchema.parse(pipeline.triggers);
    await prisma.forgePipeline.update({
        where: { id },
        // Recomputed so turning it back on does not fire what it slept through.
        data: { enabled, nextRunAt: enabled ? nextSchedule(triggers, new Date()) : null }
    });
}

/** Everything the screen shows; nothing sealed is selected. */
export async function listForges(ownerId: string) {
    return prisma.forgeAccount.findMany({
        where: { ownerId },
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            kind: true,
            baseUrl: true,
            login: true,
            pipelines: {
                orderBy: { createdAt: "asc" },
                take: 100,
                select: {
                    id: true,
                    repo: true,
                    workflow: true,
                    triggers: true,
                    enabled: true,
                    gaps: true,
                    pool: { select: { name: true } },
                    runs: {
                        orderBy: { createdAt: "desc" },
                        take: 5,
                        select: {
                            id: true,
                            ref: true,
                            sha: true,
                            trigger: true,
                            state: true,
                            log: true,
                            createdAt: true
                        }
                    }
                }
            }
        }
    });
}
