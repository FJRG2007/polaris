/**
 * The external checks as stored. The address, the signing secret and the
 * headers are sealed together and never come back to a screen; each process
 * keeps the open copy until the revision moves, as the rules do.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { recordAudit } from "@/lib/audit-service";
import type { Scope } from "@/lib/polar/rules/store";
import { unavailable } from "@/lib/polar/rules/errors";
import * as schema from "@/lib/polar/checkpoints/schema";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { newCheckSecret, type CheckTarget } from "@/lib/polar/checkpoints/send";
import { checksDb, CHECKS_REVISION, type CheckRow, type ChecksDb } from "@/lib/polar/checkpoints/db";

export interface ActiveCheck extends Scope {
    id: string;
    name: string;
    mode: schema.CheckMode;
    phases: readonly schema.CheckPhase[];
    onFailure: "block" | "allow";
    includePerson: boolean;
    teams: readonly string[];
    target: CheckTarget;
}

export interface CheckView {
    id: string;
    name: string;
    mode: schema.CheckMode;
    phases: schema.CheckPhase[];
    timeoutMs: number;
    onFailure: "block" | "allow";
    includePerson: boolean;
    teams: string[];
    /** Only the server's name; a path or a query can hold a token. */
    host: string;
    headerNames: string[];
}

const sealedSchema = schema.checkInputSchema.pick({ headers: true }).extend({
    url: schema.checkInputSchema.shape.url.unwrap(),
    headers: schema.checkInputSchema.shape.headers.unwrap(),
    secret: schema.checkInputSchema.shape.name.max(200)
});
type Sealed = { url: string; headers: schema.CheckHeader[]; secret: string };

function seal(value: Sealed) {
    const blob = encryptSecret(JSON.stringify(value), loadEnv().POLARIS_MASTER_KEY);
    return { encrypted: blob.ciphertext, nonce: blob.nonce, keyId: blob.keyId };
}

function open(row: CheckRow): Sealed {
    const text = decryptSecret(
        { ciphertext: Buffer.from(row.encrypted), nonce: Buffer.from(row.nonce), keyId: row.keyId },
        loadEnv().POLARIS_MASTER_KEY
    );
    return sealedSchema.parse(JSON.parse(text));
}

function toActive(row: CheckRow): ActiveCheck {
    const { url, headers, secret } = open(row);
    const instance = row.level === "instance";
    return {
        id: row.id,
        level: row.level as Scope["level"],
        ownerId: row.ownerId,
        name: row.name,
        mode: row.mode as schema.CheckMode,
        phases: row.phases as schema.CheckPhase[],
        onFailure: row.onFailure === "allow" ? "allow" : "block",
        includePerson: row.includePerson,
        teams: row.teams,
        target: { url, headers, secret, timeoutMs: row.timeoutMs, instance }
    };
}

const toView = (row: CheckRow): CheckView => ({
    id: row.id,
    name: row.name,
    mode: row.mode as schema.CheckMode,
    phases: row.phases as schema.CheckPhase[],
    timeoutMs: row.timeoutMs,
    onFailure: row.onFailure === "allow" ? "allow" : "block",
    includePerson: row.includePerson,
    teams: row.teams,
    host: row.host,
    headerNames: row.headerNames
});

let cache: { revision: number; checks: ActiveCheck[] } | null = null;

/** Every check that is on or watching. Unreadable is closed: nothing is sent. */
export async function activeChecks(): Promise<ActiveCheck[]> {
    try {
        const db = checksDb();
        const state = await db.polarRuleRevision.findUnique({ where: { scope: CHECKS_REVISION } });
        const revision = state?.revision ?? 0;
        if (cache?.revision === revision) return cache.checks;
        const rows = await db.polarCheck.findMany({ where: { mode: { not: "off" } }, orderBy: { id: "asc" } });
        const checks = rows.map(toActive);
        cache = { revision, checks };
        return checks;
    } catch (error) {
        console.error("polar checks: could not read", error instanceof Error ? error.message : error);
        throw unavailable();
    }
}

export async function listChecks(scope: Scope): Promise<CheckView[]> {
    const rows = await checksDb().polarCheck.findMany({
        where: { ...scope },
        orderBy: { id: "asc" },
        take: schema.CHECKS_MOST
    });
    return rows.map(toView);
}

/** One of this list's checks, open, whatever its state: for the test button. */
export async function checkOf(scope: Scope, id: string): Promise<ActiveCheck | null> {
    const row = await checksDb().polarCheck.findFirst({ where: { id, ...scope } });
    return row ? toActive(row) : null;
}

async function bump(db: ChecksDb): Promise<void> {
    await db.polarRuleRevision.upsert({
        where: { scope: CHECKS_REVISION },
        create: { scope: CHECKS_REVISION, revision: 1 },
        update: { revision: { increment: 1 } }
    });
    cache = null;
}

/** Teams of another organization would never match, so they are not kept. */
async function ownTeams(scope: Scope, teams: readonly string[]): Promise<string[]> {
    if (!teams.length) return [];
    const rows = await prisma.team.findMany({
        where: { id: { in: [...teams] }, ...(scope.level === "org" ? { orgId: scope.ownerId } : {}) },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

const audited = (scope: Scope, actorId: string, action: string, id: string, metadata: Record<string, unknown>) =>
    recordAudit({
        actorId,
        action,
        targetType: "polarCheck",
        targetId: id,
        metadata,
        ...(scope.level === "org" ? { orgId: scope.ownerId } : {})
    });

export type SaveCheck =
    | { ok: true; id: string; /** Shown once, for a new check. */ secret: string | null }
    | { ok: false; reason: "full" | "missing" | "address" | "teams" };

export async function saveCheck(
    scope: Scope,
    id: string | null,
    input: schema.CheckInput,
    actorId: string
): Promise<SaveCheck> {
    const db = checksDb();
    const current = id ? await db.polarCheck.findFirst({ where: { id, ...scope } }) : null;
    if (id && !current) return { ok: false, reason: "missing" };
    const before = current ? open(current) : null;
    const url = input.url ?? before?.url;
    const address = url ? schema.checkAddress(url, scope.level === "instance") : null;
    if (!url || !address) return { ok: false, reason: "address" };
    // Another server never receives the headers written for the last one.
    const moved = before !== null && new URL(before.url).host !== address.host;
    const headers = input.headers ?? (moved ? [] : (before?.headers ?? []));
    const teams = await ownTeams(scope, input.teams);
    // Dropping every team would quietly turn "these teams" into "everyone".
    if (input.teams.length && !teams.length) return { ok: false, reason: "teams" };
    const secret = before?.secret ?? newCheckSecret();
    const data = {
        name: input.name,
        mode: input.mode,
        phases: [...new Set(input.phases)],
        timeoutMs: input.timeoutMs,
        onFailure: input.onFailure,
        includePerson: input.includePerson,
        teams,
        host: address.host,
        headerNames: headers.map((header) => header.name),
        ...seal({ url, headers, secret })
    };
    const saved = id ?? randomUUID();
    if (!id && (await db.polarCheck.count({ where: { ...scope } })) >= schema.CHECKS_MOST) {
        return { ok: false, reason: "full" };
    }
    await db.$transaction(async (tx) => {
        if (id) await tx.polarCheck.update({ where: { id }, data });
        else await tx.polarCheck.create({ data: { id: saved, ...scope, ...data } });
        await bump(tx);
    });
    cache = null;
    await audited(scope, actorId, id ? "polar.check.update" : "polar.check.create", saved, {
        name: input.name,
        mode: input.mode,
        host: address.host
    });
    return { ok: true, id: saved, secret: id ? null : secret };
}

/** A new signing secret, shown once. The old one stops at once. */
export async function rotateCheckSecret(scope: Scope, id: string, actorId: string): Promise<string | null> {
    const db = checksDb();
    const row = await db.polarCheck.findFirst({ where: { id, ...scope } });
    if (!row) return null;
    const secret = newCheckSecret();
    await db.$transaction(async (tx) => {
        await tx.polarCheck.update({ where: { id }, data: seal({ ...open(row), secret }) });
        await bump(tx);
    });
    cache = null;
    await audited(scope, actorId, "polar.check.secret", id, { name: row.name });
    return secret;
}

export async function removeCheck(scope: Scope, id: string, actorId: string): Promise<boolean> {
    const db = checksDb();
    const row = await db.polarCheck.findFirst({ where: { id, ...scope } });
    if (!row) return false;
    await db.$transaction(async (tx) => {
        await tx.polarCheck.deleteMany({ where: { id, ...scope } });
        await bump(tx);
    });
    cache = null;
    await audited(scope, actorId, "polar.check.delete", id, { name: row.name });
    return true;
}
