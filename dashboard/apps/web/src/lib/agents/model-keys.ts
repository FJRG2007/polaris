/**
 * Provider credentials, whoever brought them, and how they combine.
 *
 * Two owners can hold a key for the same provider: the person whose repositories
 * the runs belong to, and the deployment itself. Whose money a run spends is
 * settled here, once, so every screen and the dispatch path agree:
 *
 *   1. The repository owner's own keys, in the order they put them in.
 *   2. The deployment's keys, if the administrator allows them to be shared.
 *
 * That order is what makes bringing your own key mean anything - a personal key
 * that could be silently overridden by the deployment's would be a setting with
 * no effect. The fallback is a switch rather than an assumption because handing
 * every account an administrator's billing is a decision somebody has to make on
 * purpose. It defaults to on, which is what deployments already do today.
 *
 * Both kinds are rows in one table, told apart by having an owner or not. The
 * deployment's used to be a single key on the provider's Integration row - no
 * name, no end date, no order and no second key - which made an administrator's
 * credentials the poor relation of everybody else's for no reason anybody could
 * name.
 *
 * An owner may hold several keys for one provider - a work account and a
 * personal one, two spend caps, a spare for when the first is rate limited. They
 * are a list, not a set: `priority` is the order, the first key of a provider
 * that can be decrypted is the one a run is handed, and the order the providers
 * themselves appear in is the same list read from the top.
 */

import { forgetKeyLimit } from "@/lib/polar/router/health";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { getSetting, setSetting } from "@/lib/setting-store";
import { readGatewayConfig } from "@/lib/integrations/registry";
import {
    GATEWAY_SLUG,
    modelProviders,
    ANTHROPIC_HEADERS_ENV,
    ANTHROPIC_WORKSPACE_HEADER
} from "@/lib/agents/agent-providers";
import {
    agentSignins,
    isSigninRow,
    isSigninSlug,
    SIGNIN_PREFIX,
    signinSlug
} from "@/lib/agents/agent-signins";
import {
    encryptSecret,
    decryptSecret,
    secretFingerprint,
    CredentialDecryptError
} from "@polaris/storage";
import { keyLimitsOf, type KeyLimits, type KeyProbeView } from "@/lib/agents/key-limits";
import { probeViewOf } from "@/lib/agents/key-probe-view";
import { keyStrategyFor, orderByStrategy } from "@/lib/agents/key-strategy";
import { keylessProviders, keylessSecret } from "@/lib/polar/keyless";
import { keyHint } from "@/lib/agents/key-hint";
import { readOAuthSecret, spendableSecret } from "@/lib/agents/provider-oauth";
import {
    assertCloudSecretReadable,
    cloudBearer,
    readCloudSecret,
    type CloudCredential
} from "@/lib/agents/cloud-credentials";
import { freshLogin } from "@/lib/agents/provider-login-refresh";
import {
    INSTANCE,
    isOrgOwner,
    orgKeyOwner,
    ownerData,
    ownerWhere,
    type KeyOwner,
    type KeyOwnerScope
} from "@/lib/agents/key-owner";
import { readAudience, type KeyAudience } from "@/lib/agents/key-audience";
import { audienceReader } from "@/lib/agents/key-audience-read";

export { INSTANCE, orgKeyOwner, type KeyOwner, type OrgKeyOwner } from "@/lib/agents/key-owner";

/** Whether an account with no key of its own may run on the deployment's. */
const SHARE_KEY = "agents.keys.shareInstance";

/** Every slug somebody may store a key under: the catalog's providers (read
 *  live, since an operator can add one while the process runs) and the gateway,
 *  which is how an account reuses a subscription it already pays for. Agent
 *  sign-ins live in this table too, under their own prefix. */
export function isStorableProvider(slug: string): boolean {
    if (slug === GATEWAY_SLUG || isSigninSlug(slug)) return true;
    return modelProviders().some((provider) => provider.slug === slug);
}

export async function instanceKeysAreShared(): Promise<boolean> {
    // Absent means yes. A deployment that upgraded into this feature was already
    // running everything on the instance's keys, and reading an unset row as
    // "no" would stop every run on it.
    return (await getSetting(SHARE_KEY)) !== "off";
}

export async function setInstanceKeysShared(shared: boolean): Promise<void> {
    await setSetting(SHARE_KEY, shared ? "on" : "off");
}

/** A stored key as a screen sees it - never the key. */
export interface ModelKeyView {
    id: string;
    provider: string;
    name: string;
    priority: number;
    config: Record<string, unknown>;
    /** When its owner said it stops working, or null for no end. */
    expiresAt: string | null;
    lastUsedAt: string | null;
    /** Whether runs may spend it. Off keeps the row and hands it to nothing. */
    enabled: boolean;
    updatedAt: string;
    /** Its owner's own allowance on it (`key-limits.ts`). */
    limits: KeyLimits;
    /** Until when Polar's router steps over it, and the refusal that cooled
     *  it; null when it is ready. */
    coolingUntil: string | null;
    coolingReason: string | null;
    /** The masked form that tells it apart ("gsk_...16189"), or "" when it
     *  holds no single key. Never the key itself (`key-hint.ts`). */
    keyHint: string;
    /** What the periodic health probe last learned (`key-probe.ts`). */
    probe?: KeyProbeView;
    /** Who may spend it, for a deployment or organization key
     *  (`key-audience.ts`); everyone when every list is empty. Null when the
     *  stored value no longer reads, which admits nobody. */
    audience?: KeyAudience | null;
}

/** The columns a screen may see. Everything absent from here is either the
 *  credential or bookkeeping nobody reads. */
const VIEW_SELECT = {
    id: true,
    provider: true,
    name: true,
    priority: true,
    config: true,
    expiresAt: true,
    lastUsedAt: true,
    enabled: true,
    updatedAt: true,
    limits: true,
    coolingUntil: true,
    coolingReason: true,
    keyHint: true,
    probeState: true,
    probedAt: true,
    probeQuota: true,
    audience: true
} as const;

function toView(row: {
    id: string;
    provider: string;
    name: string;
    priority: number;
    config: string;
    expiresAt: Date | null;
    lastUsedAt: Date | null;
    enabled: boolean;
    updatedAt: Date;
    limits: string;
    coolingUntil: Date | null;
    coolingReason: string | null;
    keyHint: string | null;
    probeState?: string | null;
    probedAt?: Date | null;
    probeQuota?: string | null;
    audience?: string;
}): ModelKeyView {
    const cooling = row.coolingUntil && row.coolingUntil > new Date() ? row.coolingUntil : null;
    return {
        id: row.id,
        provider: row.provider,
        name: row.name,
        priority: row.priority,
        config: parseConfig(row.config),
        expiresAt: row.expiresAt?.toISOString() ?? null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        enabled: row.enabled,
        updatedAt: row.updatedAt.toISOString(),
        limits: keyLimitsOf(row.limits),
        coolingUntil: cooling?.toISOString() ?? null,
        coolingReason: cooling ? row.coolingReason : null,
        keyHint: row.keyHint ?? "",
        probe: probeViewOf(row),
        audience: readAudience(row.audience)
    };
}

/** The order every read of an owner's keys uses. Creation breaks a tie so a list
 *  with removed rows, whose positions are then no longer contiguous, still reads
 *  the same on every screen. */
const BY_PRIORITY = [{ priority: "asc" }, { createdAt: "asc" }] as const;

/** A key that is switched on and has not passed its end date. Written once
 *  because "usable" has to mean the same thing everywhere, and called rather than
 *  held because the moment it compares against is the moment of the read - a
 *  constant here would freeze "now" at the first import and keep handing out
 *  keys that expired while the process was up. */
const spendable = () => ({
    enabled: true,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
});

/** A config naming this workspace, or naming none when it is null. */
function withWorkspace(
    config: Record<string, unknown>,
    workspaceId: string | null
): Record<string, unknown> {
    const { workspaceId: _previous, ...rest } = config;
    return workspaceId ? { ...rest, workspaceId } : rest;
}

/** The Anthropic workspace a stored key names, or null when it names none. */
export function workspaceOf(config: Record<string, unknown> | string): string | null {
    const read = typeof config === "string" ? parseConfig(config) : config;
    return typeof read.workspaceId === "string" && read.workspaceId ? read.workspaceId : null;
}

function parseConfig(json: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(json);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

/** What this owner has, in the order it wants them tried. Expired keys are
 *  included: they are still theirs, and a row that vanished on its expiry date
 *  would look like Polaris lost it. */
export async function listModelKeys(owner: KeyOwner): Promise<ModelKeyView[]> {
    const rows = await prisma.userModelKey.findMany({
        where: ownerWhere(owner),
        select: VIEW_SELECT,
        orderBy: [...BY_PRIORITY]
    });
    const missing = rows.filter((row) => row.keyHint === null).map((row) => row.id);
    if (missing.length === 0) return rows.map(toView);
    const filled = await backfillKeyHints(missing);
    return rows.map((row) =>
        toView(filled.has(row.id) ? { ...row, keyHint: filled.get(row.id)! } : row)
    );
}

/**
 * Write the hint of rows stored before hints existed, and return them by id.
 *
 * Only the app can decrypt a key, so the migration cannot fill the column; the
 * first listing that meets a row without one does, once. A key this deployment
 * can no longer decrypt stays null and is retried on the next listing, since the
 * master key it was written under may come back.
 */
async function backfillKeyHints(ids: string[]): Promise<Map<string, string>> {
    const rows = await prisma.userModelKey.findMany({
        where: { id: { in: ids }, keyHint: null },
        select: {
            id: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true
        }
    });
    const filled = new Map<string, string>();
    for (const row of rows) {
        const secret = readSecret(row);
        if (secret === null) continue;
        filled.set(row.id, keyHint(spendableSecret(secret)));
    }
    await Promise.all(
        [...filled].map(([id, hint]) =>
            prisma.userModelKey.updateMany({
                where: { id, keyHint: null },
                data: { keyHint: hint }
            })
        )
    );
    return filled;
}

/** Which provider one of this owner's keys belongs to, or null when it holds no
 *  such key. Never returns the credential - only what to check it against. */
export async function providerOfModelKey(owner: KeyOwner, id: string): Promise<string | null> {
    const row = await prisma.userModelKey.findFirst({
        where: { id, ...ownerWhere(owner) },
        select: { provider: true }
    });
    return row?.provider ?? null;
}

/** The secret one of this owner's keys holds and the workspace it names, so a
 *  new workspace can be checked against the key it will act with. Null when the
 *  owner holds no such key; a secret of null when it cannot be read here. */
export async function heldModelKey(
    owner: KeyOwner,
    id: string
): Promise<{ secret: string | null; workspaceId: string | null } | null> {
    const row = await prisma.userModelKey.findFirst({
        where: { id, ...ownerWhere(owner) },
        select: {
            id: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true
        }
    });
    if (!row) return null;
    const secret = readSecret(row);
    return {
        secret: secret === null ? null : spendableSecret(secret),
        workspaceId: workspaceOf(row.config)
    };
}

/** The stored cloud credential of one of this owner's keys, for the server to
 *  merge an edit with - never handed to a screen. `credential` is null when the
 *  row is not in the structured form (a raw key) or cannot be decrypted here;
 *  the whole result is null when the owner holds no such key. */
export async function heldCloudCredential(
    owner: KeyOwner,
    id: string
): Promise<{ provider: string; credential: CloudCredential | null } | null> {
    const row = await prisma.userModelKey.findFirst({
        where: { id, ...ownerWhere(owner) },
        select: {
            id: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true
        }
    });
    if (!row) return null;
    const secret = readSecret(row);
    const credential = secret === null ? null : readCloudSecret(secret);
    return {
        provider: row.provider,
        credential: credential?.provider === row.provider ? credential : null
    };
}

/**
 * What "the same credential" means, per provider.
 *
 * For a provider it is the key, and two rows holding one key are a duplicate. For
 * the gateway it is the key AND the endpoint: the token is frequently nothing at
 * all, so two gateways on the same network would otherwise collide on the
 * placeholder and only the first could be added.
 */
function fingerprintScope(provider: string, config?: Record<string, unknown>): string {
    if (provider !== GATEWAY_SLUG) return `model-key:${provider}`;
    const baseUrl = typeof config?.baseUrl === "string" ? config.baseUrl.replace(/\/+$/, "") : "";
    return `model-key:${provider}:${baseUrl}`;
}

/**
 * The stored form of a secret: the envelope, plus the fingerprint that is the
 * only way to notice the same credential arriving twice.
 *
 * Writing a secret always resets `expiryNotice`, because whatever Polaris last
 * announced was about the key that is no longer there.
 */
function envelope(secret: string, provider: string, config?: Record<string, unknown>) {
    const master = loadEnv().POLARIS_MASTER_KEY;
    const blob = encryptSecret(secret.trim(), master);
    return {
        encryptedSecret: blob.ciphertext,
        secretNonce: blob.nonce,
        secretKeyId: blob.keyId,
        secretFingerprint: secretFingerprint(
            secret.trim(),
            fingerprintScope(provider, config),
            master
        ),
        keyHint: keyHint(spendableSecret(secret.trim())),
        expiryNotice: ""
    };
}

/**
 * Whether this owner already calls a key by this name.
 *
 * Compared here rather than by the database, because the unique index is exact
 * and "Prod" beside "prod" is one name to the person reading the table. Done in
 * memory over the owner's own rows - there are a handful - since the
 * case-insensitive filter Postgres would use is not available on the SQLite the
 * dev setup runs on, and a rule that only holds in production is not a rule.
 */
export async function ownerHasModelKeyName(
    owner: KeyOwner,
    name: string,
    exceptId?: string
): Promise<boolean> {
    const rows = await prisma.userModelKey.findMany({
        where: ownerWhere(owner),
        select: { id: true, name: true }
    });
    const wanted = name.trim().toLowerCase();
    return rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === wanted);
}

/** Whether this owner already holds this exact secret for this provider, other
 *  than as the row being edited. The same key stored twice is two rows that
 *  expire together, hit one rate ceiling together, and look like a spare. */
export async function ownerHasModelSecret(
    owner: KeyOwner,
    provider: string,
    secret: string,
    options: { exceptId?: string; config?: Record<string, unknown> } = {}
): Promise<boolean> {
    const { exceptId, config } = options;
    const fingerprint = secretFingerprint(
        secret.trim(),
        fingerprintScope(provider, config),
        loadEnv().POLARIS_MASTER_KEY
    );
    const row = await prisma.userModelKey.findFirst({
        where: {
            ...ownerWhere(owner),
            provider,
            secretFingerprint: fingerprint,
            ...(exceptId ? { id: { not: exceptId } } : {})
        },
        select: { id: true }
    });
    return row !== null;
}

/**
 * Which of these keys this owner already holds, in one query: the keyed
 * fingerprint of each, matched on the `[userId, provider, secretFingerprint]`
 * index. Returns the indexes of the ones already stored. For an import's
 * preview, which flags a duplicate before anything is checked or written.
 */
export async function storedSecretIndexes(
    owner: KeyOwner,
    entries: ReadonlyArray<{ provider: string; secret: string }>
): Promise<Set<number>> {
    if (entries.length === 0) return new Set();
    const masterKey = loadEnv().POLARIS_MASTER_KEY;
    const prints = entries.map((entry) =>
        secretFingerprint(entry.secret.trim(), fingerprintScope(entry.provider), masterKey)
    );
    const rows = await prisma.userModelKey.findMany({
        where: { ...ownerWhere(owner), secretFingerprint: { in: [...new Set(prints)] } },
        select: { provider: true, secretFingerprint: true },
        take: entries.length * 2
    });
    const held = new Set(rows.map((row) => `${row.provider}\u0000${row.secretFingerprint}`));
    const found = new Set<number>();
    entries.forEach((entry, index) => {
        if (held.has(`${entry.provider}\u0000${prints[index]}`)) found.add(index);
    });
    return found;
}

/** The names this owner's keys already use, for naming imported ones. */
export async function modelKeyNames(owner: KeyOwner, take = 2_000): Promise<Set<string>> {
    const rows = await prisma.userModelKey.findMany({
        where: ownerWhere(owner),
        select: { name: true },
        take
    });
    return new Set(rows.map((row) => row.name.toLowerCase()));
}

/**
 * Store a new one, at the end of the list.
 *
 * The end rather than the front because a key somebody just added is the one
 * they know least about: putting it in front would silently re-point every run
 * at it. Moving it up is one drag, and it is theirs to make.
 *
 * The key is encrypted here; nothing keeps a plaintext copy, including the
 * caller.
 */
export async function createModelKey(
    owner: KeyOwner,
    input: {
        provider: string;
        name: string;
        secret: string;
        config?: Record<string, unknown>;
        expiresAt?: Date | null;
    }
): Promise<ModelKeyView> {
    assertCloudSecretReadable(input.provider, input.secret);
    const last = await prisma.userModelKey.findFirst({
        where: ownerWhere(owner),
        orderBy: { priority: "desc" },
        select: { priority: true }
    });
    const row = await prisma.userModelKey.create({
        data: {
            ...ownerData(owner),
            provider: input.provider,
            name: input.name,
            priority: (last?.priority ?? -1) + 1,
            config: JSON.stringify(input.config ?? {}),
            expiresAt: input.expiresAt ?? null,
            ...envelope(input.secret, input.provider, input.config)
        },
        select: VIEW_SELECT
    });
    return toView(row);
}

/**
 * Rename one, replace its key, move its expiry, or all three.
 *
 * A secret of undefined leaves the stored one alone - that is what makes a
 * rename a rename, rather than a form that quietly wipes the credential because
 * the write-only field was left empty. `expiresAt` is different: it is a plain
 * field, so null there means "no expiry" and undefined means "not mentioned".
 */
export async function updateModelKey(
    owner: KeyOwner,
    id: string,
    input: {
        name?: string;
        secret?: string;
        config?: Record<string, unknown>;
        /** Anthropic only: a workspace to name, null to stop naming one,
         *  undefined to leave it as it is. Kept beside whatever else the config
         *  holds rather than replacing it. */
        workspaceId?: string | null;
        expiresAt?: Date | null;
    }
): Promise<boolean> {
    const held = await prisma.userModelKey.findFirst({
        where: { id, ...ownerWhere(owner) },
        select: { provider: true, config: true }
    });
    if (!held) return false;
    assertCloudSecretReadable(held.provider, input.secret);

    // The gateway's fingerprint takes in its endpoint, so a key rewritten
    // alongside a new endpoint has to be fingerprinted against the new one.
    const base = input.config ?? parseConfig(held.config);
    const config = input.workspaceId === undefined ? base : withWorkspace(base, input.workspaceId);
    const configChanged = input.config !== undefined || input.workspaceId !== undefined;

    await prisma.userModelKey.update({
        where: { id },
        data: {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.secret === undefined ? {} : envelope(input.secret, held.provider, config)),
            // A new secret is a new answer: a refusal of the old one says nothing
            // about it, and leaving it marked would keep the screen saying Refused.
            ...(input.secret === undefined ? {} : { coolingUntil: null, coolingReason: null }),
            ...(configChanged ? { config: JSON.stringify(config) } : {}),
            // A date pushed out has to start the warnings over, or the one already
            // sent would be the last thing said about a key that is fine now.
            ...(input.expiresAt === undefined
                ? {}
                : { expiresAt: input.expiresAt, expiryNotice: "" })
        }
    });
    return true;
}

/** Remove one. Scoped by owner, so an id from somewhere else deletes nothing. */
/** Switch one of this owner's keys on or off. False when it holds no such key.
 *  The row, its name and its place in the order are kept either way. */
export async function setModelKeyEnabled(
    owner: KeyOwner,
    id: string,
    enabled: boolean
): Promise<boolean> {
    const result = await prisma.userModelKey.updateMany({
        where: { id, ...ownerWhere(owner) },
        data: { enabled }
    });
    return result.count > 0;
}

/** Set one of this owner's keys' own allowance (`key-limits.ts`). False when
 *  it holds no such key. */
export async function setModelKeyLimits(
    owner: KeyOwner,
    id: string,
    limits: KeyLimits
): Promise<boolean> {
    const result = await prisma.userModelKey.updateMany({
        where: { id, ...ownerWhere(owner) },
        data: { limits: JSON.stringify(limits) }
    });
    return result.count > 0;
}

/** Set who may spend one of a deployment's or organization's keys
 *  (`key-audience.ts`). False when the owner holds no such key. The caller has
 *  checked every id in it against the owner (`audienceRefusal`). */
export async function setModelKeyAudience(
    owner: KeyOwner,
    id: string,
    audience: string
): Promise<boolean> {
    const result = await prisma.userModelKey.updateMany({
        where: { id, ...ownerWhere(owner) },
        data: { audience }
    });
    return result.count > 0;
}

/** Put one of this owner's keys back in the router's rotation now, rather than
 *  when its cool-down ends. False when it holds no such key. */
export async function clearModelKeyCooling(owner: KeyOwner, id: string): Promise<boolean> {
    const result = await prisma.userModelKey.updateMany({
        where: { id, ...ownerWhere(owner) },
        data: { coolingUntil: null, coolingReason: null }
    });
    // The router holds a named limit in memory too.
    if (result.count > 0) forgetKeyLimit(id);
    return result.count > 0;
}

export async function deleteModelKey(owner: KeyOwner, id: string): Promise<boolean> {
    const result = await prisma.userModelKey.deleteMany({ where: { id, ...ownerWhere(owner) } });
    return result.count > 0;
}

/**
 * Write a new order.
 *
 * Ids this owner does not hold are ignored rather than refused: the list is
 * rewritten from what it does hold, so a stale row a screen still remembers
 * cannot renumber somebody else's keys or wedge the whole save. Anything left
 * out keeps its place after the ones named, in the order it already had.
 */
export async function reorderModelKeys(owner: KeyOwner, ids: string[]): Promise<void> {
    const rows = await prisma.userModelKey.findMany({
        where: ownerWhere(owner),
        select: { id: true },
        orderBy: [...BY_PRIORITY]
    });
    const held = new Set(rows.map((row) => row.id));
    const named = ids.filter((id) => held.has(id));
    const ordered = [...new Set([...named, ...rows.map((row) => row.id)])];

    await prisma.$transaction(
        ordered.map((id, index) =>
            prisma.userModelKey.update({ where: { id }, data: { priority: index } })
        )
    );
}

/** A stored key as the health probe reads it (`key-probe.ts`). */
export interface ProbeCandidate {
    id: string;
    userId: string | null;
    provider: string;
    /** Null when it cannot be decrypted here, or holds a login or a cloud
     *  account rather than one key: `account-probe.ts` asks about those. */
    secret: string | null;
    /** What the row holds, decrypted; null or "" when there is nothing to send. */
    stored?: string | null;
    /** Set for an agent sign-in: what a renewal of its login needs. */
    signin?: SigninRow | null;
    /** The row itself, for a login that is renewed and written back. */
    row?: StoredKey;
    workspaceId: string | null;
    coolingReason: string | null;
    probeState: string;
    probeFailures: number;
    probeDueAt: Date | null;
}

/**
 * The keys whose health probe is due, oldest due first and never-probed
 * before them: switched on, not expired, sign-ins included, gateways not (an
 * endpoint of the owner's own is proven by its runs). Bounded by `take` on the
 * `probeDueAt` index.
 */
export async function probeCandidates(now: Date, take: number): Promise<ProbeCandidate[]> {
    const rows = await prisma.userModelKey.findMany({
        where: {
            enabled: true,
            AND: [
                { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
                { OR: [{ probeDueAt: null }, { probeDueAt: { lte: now } }] }
            ],
            provider: { not: GATEWAY_SLUG }
        },
        select: {
            id: true,
            userId: true,
            name: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true,
            coolingUntil: true,
            coolingReason: true,
            probeState: true,
            probeFailures: true,
            probeDueAt: true
        },
        orderBy: [{ probeDueAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
        take
    });
    return rows.map((row) => {
        const read = readSecret(row);
        const signin = isSigninRow(row.provider);
        const plain =
            !signin && read !== null && read !== "" && !readOAuthSecret(read) && !readCloudSecret(read);
        return {
            id: row.id,
            userId: row.userId,
            provider: row.provider,
            secret: plain ? read : null,
            stored: read,
            signin: signin && read ? toSigninRow({ row, secret: read }) : null,
            row,
            workspaceId: row.provider === "anthropic" ? workspaceOf(row.config) : null,
            coolingReason: row.coolingReason,
            probeState: row.probeState,
            probeFailures: row.probeFailures,
            probeDueAt: row.probeDueAt
        };
    });
}

/** One sign-in row by its id, whoever owns it: the re-read of a renewal the
 *  health probe makes. */
export async function signinRowById(id: string): Promise<SigninRow | null> {
    const row = await prisma.userModelKey.findUnique({
        where: { id },
        select: {
            id: true,
            name: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true,
            coolingUntil: true,
            coolingReason: true
        }
    });
    const secret = row ? readSecret(row) : null;
    return row && secret ? toSigninRow({ row, secret }) : null;
}

/**
 * Every key this owner holds, decrypted, for an export the owner confirmed
 * with a fresh proof (`key-transfer-actions.ts`). The one place outside a run
 * that reads a key back, and only ever the owner's own rows: the deployment's
 * when `owner` is null. Bounded by `take`; a row this deployment cannot
 * decrypt, or one that holds a login rather than a key, carries no secret.
 */
export async function revealModelKeys(
    owner: KeyOwner,
    take: number
): Promise<
    Array<{
        id: string;
        provider: string;
        name: string;
        secret: string | null;
        limits: KeyLimits;
        config: Record<string, unknown>;
    }>
> {
    const rows = await prisma.userModelKey.findMany({
        where: { ...ownerWhere(owner), NOT: { provider: { startsWith: SIGNIN_PREFIX } } },
        select: {
            id: true,
            provider: true,
            name: true,
            config: true,
            limits: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true
        },
        orderBy: [...BY_PRIORITY],
        take
    });
    return rows.map((row) => {
        const read = readSecret(row);
        const plain = read !== null && !readOAuthSecret(read) && !readCloudSecret(read);
        return {
            id: row.id,
            provider: row.provider,
            name: row.name,
            secret: plain ? read : null,
            limits: keyLimitsOf(row.limits),
            config: parseConfig(row.config)
        };
    });
}

/** One stored credential, as the resolution path reads it. */
export interface StoredKey {
    id: string;
    provider: string;
    config: string;
    encryptedSecret: Uint8Array;
    secretNonce: Uint8Array;
    secretKeyId: string;
    name?: string;
    limits?: string;
    coolingUntil?: Date | null;
    coolingReason?: string | null;
    /** Who may spend it (`key-audience.ts`); "" is everyone. */
    audience?: string;
}

/**
 * Every key this owner can actually spend, in its own order.
 *
 * An expired one is left out here rather than filtered later, so there is one
 * place that decides what "usable" means and no path that can forget: the date
 * its owner set is the date it stops being handed to a run.
 */
async function storedKeys(owner: KeyOwner): Promise<StoredKey[]> {
    return prisma.userModelKey.findMany({
        where: { ...ownerWhere(owner), ...spendable() },
        select: {
            id: true,
            provider: true,
            config: true,
            encryptedSecret: true,
            secretNonce: true,
            secretKeyId: true,
            name: true,
            limits: true,
            coolingUntil: true,
            coolingReason: true,
            audience: true
        },
        orderBy: [...BY_PRIORITY]
    });
}

/** The deployment's spendable keys this person may spend: none when the
 *  deployment does not share them. */
async function instanceKeysFor(
    userId: string | null,
    admit = audienceReader(userId)
): Promise<StoredKey[]> {
    if (!(await instanceKeysAreShared())) return [];
    return admit(await storedKeys(INSTANCE), null);
}

/** An organization's spendable keys this person may spend; none without an
 *  organization. The caller has confirmed the person acts for it. */
async function orgKeysFor(
    userId: string | null,
    orgId: string | null,
    admit = audienceReader(userId)
): Promise<StoredKey[]> {
    if (!orgId) return [];
    return admit(await storedKeys(orgKeyOwner(orgId)), orgId);
}

/**
 * Decrypt one, or null when it cannot be read.
 *
 * A key written under a master key this deployment no longer has is not an error
 * to raise at a run: it is simply a credential this instance does not hold.
 *
 * An empty envelope is not a failure either - it is a row that deliberately
 * carries no credential, which only a gateway that wants no token has. That is
 * the shape the deployment's own gateway arrived in when it was carried over
 * from its Integration row, where a missing key was a missing column rather than
 * a stored placeholder.
 */
function readSecret(row: StoredKey): string | null {
    if (row.encryptedSecret.length === 0) return "";
    try {
        return decryptSecret(
            {
                ciphertext: Buffer.from(row.encryptedSecret),
                nonce: Buffer.from(row.secretNonce),
                keyId: row.secretKeyId
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch (caught) {
        if (caught instanceof CredentialDecryptError) return null;
        throw caught;
    }
}

/** The first key of this provider that can actually be read, with the row it came
 *  from so the caller can note that it was used. */
/** The order kept, with the accounts still cooling last: asked only when no
 *  other is left. */
function readyFirst<T extends { coolingUntil?: Date | null }>(rows: readonly T[]): T[] {
    const now = Date.now();
    const cooling = (row: T) => (row.coolingUntil && row.coolingUntil.getTime() > now ? 1 : 0);
    return [...rows].sort((a, b) => cooling(a) - cooling(b));
}

function firstUsable(
    keys: StoredKey[],
    provider: string
): { row: StoredKey; secret: string } | null {
    for (const row of readyFirst(keys)) {
        if (row.provider !== provider) continue;
        const secret = readSecret(row);
        // Compared against null rather than tested for truth: a gateway that
        // needs no token holds an empty secret, and it is still a usable row.
        if (secret !== null) return { row, secret };
    }
    return null;
}

/** Which providers can serve a run for this person - their own keys and, where
 *  the deployment shares them, its own. This is what every screen belonging to a
 *  person should offer models from; `connectedProviders` answers the narrower
 *  question of what the deployment itself holds. Ordered: the account's own
 *  preference first, then whatever the deployment adds under it. */
export async function providersFor(userId: string): Promise<string[]> {
    return [...(await keySourcesFor(userId)).keys()];
}

/**
 * Which providers the DEPLOYMENT can serve a run with.
 *
 * Not the same question as which ones a given person can. Somebody may hold
 * their own key for a provider this has never heard of, and may be barred from
 * spending the deployment's - `providersFor` answers for a person, and is what
 * every screen belonging to one should call. This one is for the places with
 * nobody to resolve for: the setup wizard, and the deployment-wide defaults
 * under /admin.
 */
export async function connectedProviders(): Promise<string[]> {
    return usableProviders(await activeKeys(INSTANCE));
}

/** Provider and config of an owner's spendable keys, in their order. Enough to
 *  say which providers are covered without decrypting anything. */
async function activeKeys(
    owner: KeyOwner
): Promise<Array<{ provider: string; config: string; audience: string }>> {
    return prisma.userModelKey.findMany({
        where: { ...ownerWhere(owner), ...spendable() },
        select: { provider: true, config: true, audience: true },
        orderBy: [...BY_PRIORITY]
    });
}

/**
 * The providers a list of keys covers, in the order the list gives them.
 *
 * The gateway joins on different terms: it holds no provider key, so what makes
 * it usable is an endpoint and a model to ask it for. A token is optional there
 * - plenty of them accept unauthenticated calls from inside the network - so
 * requiring one would hide a gateway that works.
 */
function usableProviders(keys: Array<{ provider: string; config: string }>): string[] {
    const providers: string[] = [];
    for (const row of keys) {
        if (providers.includes(row.provider)) continue;
        if (row.provider === GATEWAY_SLUG) {
            const config = readGatewayConfig(parseConfig(row.config));
            if (!config.baseUrl || !config.model) continue;
        }
        providers.push(row.provider);
    }
    return providers;
}

/**
 * Who pays for a provider's credential: "own" is money that is not the
 * deployment's - the person's own keys and, after them, those of the
 * organization they act for - and "instance" is the deployment's. An
 * organization's key is told apart by the `orgId` its credential carries; it is
 * not the deployment's billing, so it needs no `polar.spend` and counts against
 * no deployment ceiling.
 */
export type KeySource = "own" | "instance";

/**
 * Where each provider's credential comes from for this person, provider slug to
 * source, in the order the account would have them tried: their own, then the
 * organization's when `orgId` names the one they act for (already checked
 * against its roster), then the deployment's. A provider absent from the map
 * has no credential at all. Organization and deployment keys count only where
 * their audience admits the person.
 */
export async function keySourcesFor(
    userId: string,
    orgId: string | null = null
): Promise<Map<string, KeySource>> {
    const admit = audienceReader(userId);
    const [own, org, instance, shared] = await Promise.all([
        // Expired keys are not credentials. Counting one would say a provider is
        // covered by this account and stop the deployment's key from stepping in
        // underneath it.
        activeKeys(userId),
        orgId ? activeKeys(orgKeyOwner(orgId)).then((rows) => admit(rows, orgId)) : [],
        activeKeys(INSTANCE).then((rows) => admit(rows, null)),
        instanceKeysAreShared()
    ]);

    // Written first, so the account's own order is the map's order and a personal
    // key always wins the entry.
    const sources = new Map<string, KeySource>();
    for (const provider of usableProviders(own)) sources.set(provider, "own");
    for (const provider of usableProviders(org)) {
        if (!sources.has(provider)) sources.set(provider, "own");
    }
    if (shared) {
        for (const provider of usableProviders(instance)) {
            if (!sources.has(provider)) sources.set(provider, "instance");
        }
    }
    // The keyless providers an administrator switched on cover a provider no
    // key does, as the deployment's (`polar/keyless.ts`).
    for (const provider of await keylessProviders()) {
        if (!sources.has(provider)) sources.set(provider, "instance");
    }
    return sources;
}

/**
 * The providers one owner's keys reach for this person, read the way a chat
 * reads them (`chatCredentialsFor`): their own keys only when the owner is
 * them, an organization's or the deployment's where the key's audience admits
 * them, and the deployment's only while it shares them. What a providers
 * table's Test asks before it offers itself.
 */
export async function providersReachedFrom(userId: string, owner: KeyOwner): Promise<Set<string>> {
    const admit = audienceReader(userId);
    let rows: Array<{ provider: string; config: string; audience: string }>;
    if (owner === INSTANCE) {
        if (!(await instanceKeysAreShared())) return new Set();
        rows = await admit(await activeKeys(INSTANCE), null);
    } else if (isOrgOwner(owner)) rows = await admit(await activeKeys(owner), owner.orgId);
    else if (owner === userId) rows = await activeKeys(owner);
    else return new Set();
    return new Set(usableProviders(rows));
}

/**
 * The environment a run is handed, resolved for whoever owns the repository.
 *
 * Every provider that resolves is included rather than only the one the chosen
 * model needs: the agent CLIs pick a substitute themselves when a model is
 * unreachable, and handing over one key would turn a recoverable substitution
 * into a failed run. A provider the account holds several keys for contributes
 * one - the first that reads - because the variable the CLIs look at holds one
 * value, and which one is the order the account set.
 *
 * Returns null - distinct from an empty object - when the store could not be
 * read at all, so a run can tell "nobody has stored one" from "the store blinked"
 * and not report the second as the first.
 */
export async function runSecretsFor(userId: string | null): Promise<Record<string, string> | null> {
    try {
        const own = userId ? await storedKeys(userId) : [];
        const instance = await instanceKeysFor(userId);

        const secrets: Record<string, string> = {};
        const used: string[] = [];
        for (const provider of modelProviders()) {
            const picked = firstUsable(own, provider.slug) ?? firstUsable(instance, provider.slug);
            if (!picked || !picked.secret) continue;
            // A stored login hands a run its access token, renewed first when
            // it is about to end: a CLI cannot renew a token it was handed, so
            // one that lapses minutes into the session fails every turn after.
            // A cloud account hands a run only a key its CLI can read from
            // that variable; AWS keys and service accounts are not one.
            const cloud = readCloudSecret(picked.secret);
            if (cloud) {
                const bearer = cloudBearer(cloud);
                if (!bearer) continue;
                secrets[provider.envVar] = bearer;
            } else {
                secrets[provider.envVar] = (await unwrapLogin(picked.row, picked.secret)).secret;
            }
            used.push(picked.row.id);
            if (provider.slug === "anthropic") applyWorkspace(secrets, picked.row);
        }

        applyGateway(secrets, own, instance, used);
        await noteUsed(used);
        return secrets;
    } catch {
        return null;
    }
}

/** What the stored key or sign-in a run would spend for `provider` is called, picked
 *  as `runSecretsFor` picks it. Null when none is stored or none can be read. */
export async function runKeyNameFor(userId: string, provider: string): Promise<string | null> {
    const picked =
        firstUsable(await storedKeys(userId), provider) ??
        firstUsable(await instanceKeysFor(userId), provider);
    return picked?.row.name || null;
}

/**
 * The workspace an Anthropic key acts in, for the agent CLIs.
 *
 * Claude Code adds every `Name: Value` line of ANTHROPIC_CUSTOM_HEADERS to its
 * requests, which is the only way to hand it the header a key not tied to one
 * workspace needs: https://code.claude.com/docs/en/env-vars
 * The header itself: https://platform.claude.com/docs/en/manage-claude/authentication#select-a-workspace
 */
function applyWorkspace(secrets: Record<string, string>, row: StoredKey): void {
    const workspaceId = workspaceOf(row.config);
    if (workspaceId) {
        secrets[ANTHROPIC_HEADERS_ENV] = `${ANTHROPIC_WORKSPACE_HEADER}: ${workspaceId}`;
    }
}

/** One provider's credential for a chat call, and whose it is. */
export interface ChatCredential {
    provider: string;
    source: KeySource;
    secret: string;
    /** Set for the gateway only: the endpoint the key belongs to. */
    baseUrl: string | null;
    /** Set for the gateway only: the one model it serves. */
    gatewayModel: string | null;
    /** Set for an Anthropic key that is not tied to one workspace: the one it
     *  acts in, sent with every request. */
    workspaceId?: string | null;
    /** The stored row it came from, so the router can cool it down, hold it
     *  to its allowance and record what it spent. */
    keyId?: string;
    keyName?: string;
    limits?: KeyLimits;
    /** Until when the router steps over it, when a provider refused it lately. */
    coolingUntil?: Date | null;
    coolingReason?: string | null;
    /** Set for a subscription login: what the vendor said at sign-in (an API
     *  address, an instance). */
    oauth?: Record<string, string>;
    /** Set for an organization's key: the organization that owns it. */
    orgId?: string;
}

/**
 * The credential a chat with this person spends for one provider: their own key
 * first, then the organization's they act for, then the deployment's when it
 * shares them - the order every run uses. `payer` narrows it to their own and
 * the organization's keys, or to the deployment's, when the person picked who
 * pays. Null when nothing usable is stored, or the store could not be read.
 */
export async function chatCredentialFor(
    userId: string,
    provider: string,
    payer: KeySource | null = null,
    options: CredentialOptions = {}
): Promise<ChatCredential | null> {
    const [first] = await chatCredentialsFor(userId, provider, payer, 1, options);
    if (!first) return null;
    if (first.keyId) await noteUsed([first.keyId]);
    return first;
}

/** Which shared owners a credential read may reach beyond the person's own. */
export interface CredentialOptions {
    /** The organization the call acts for, already confirmed on its roster;
     *  its keys are tried after the person's own. Null or absent reads none. */
    orgId?: string | null;
    /** False leaves the deployment's keys and keyless providers out, for a
     *  person not allowed to spend them. */
    instance?: boolean;
    /** One owner's keys and nobody else's: the person's own (`account`) or
     *  the organization's (`org`). Absent reads the usual order. */
    only?: KeyOwnerScope | null;
}

/**
 * Every credential a chat with this person may spend for one provider, in the
 * order they are tried: their own keys in their order, then the organization's
 * the call acts for, then the deployment's when it shares them. Organization
 * and deployment keys are read only where their audience admits the person. What Polar's router walks when one key is refused or has
 * spent its allowance. `most` stops reading once that many decrypted. Empty
 * when nothing usable is stored, or the store could not be read. Marks none of
 * them used: the router does, for the one that answered.
 */
export async function chatCredentialsFor(
    userId: KeyOwner,
    provider: string,
    payer: KeySource | null = null,
    most = Number.POSITIVE_INFINITY,
    options: CredentialOptions = {}
): Promise<ChatCredential[]> {
    const found: ChatCredential[] = [];
    const only = options.only ?? null;
    const instanceAllowed = options.instance !== false && only === null;
    try {
        const admit = audienceReader(typeof userId === "string" ? userId : null);
        const owners: Array<[KeySource, KeyOwner, () => Promise<StoredKey[]>]> = [];
        // The deployment asking about its own keys reads them whether or not
        // members share them.
        if (userId === INSTANCE) owners.push(["instance", INSTANCE, () => storedKeys(INSTANCE)]);
        else if (typeof userId === "string") {
            const orgId = options.orgId ?? null;
            if (payer !== "instance") {
                if (only !== "org") owners.push(["own", userId, () => storedKeys(userId)]);
                if (orgId && only !== "account")
                    owners.push([
                        "own",
                        orgKeyOwner(orgId),
                        () => orgKeysFor(userId, orgId, admit)
                    ]);
            }
            if (instanceAllowed && payer !== "own")
                owners.push(["instance", INSTANCE, () => instanceKeysFor(userId, admit)]);
        }
        for (const [source, owner, read] of owners) {
            // An owner who spreads calls over this provider's keys has every
            // key read and then ordered (`key-strategy.ts`); failover stops
            // reading at `most`, as it always did.
            const strategy = await keyStrategyFor(owner, provider);
            const limit = strategy === "failover" ? most : Number.POSITIVE_INFINITY;
            const mine: ChatCredential[] = [];
            for (const row of await read()) {
                if (found.length + mine.length >= limit) break;
                if (row.provider !== provider) continue;
                const read = readSecret(row);
                if (read === null) continue;
                const { secret, oauth } = await unwrapLogin(row, read);
                const credential = credentialOf(row, source, secret, oauth);
                if (credential)
                    mine.push(
                        isOrgOwner(owner) ? { ...credential, orgId: owner.orgId } : credential
                    );
            }
            found.push(...(await orderByStrategy(owner, provider, mine)));
            if (found.length >= most) return found.slice(0, most);
        }
        // A keyless provider the administrator switched on answers last, after
        // every stored key (`polar/keyless.ts`).
        if (instanceAllowed && payer !== "own" && found.length < most) {
            const anonymous = await keylessSecret(provider);
            if (anonymous !== null) {
                found.push({
                    provider,
                    source: "instance",
                    secret: anonymous,
                    baseUrl: null,
                    gatewayModel: null
                });
            }
        }
        return found;
    } catch {
        return found;
    }
}

/** The rows of a mixed read (a person's own and the deployment's) this person
 *  may spend: their own always, the deployment's where its audience admits them. */
async function sharedAdmitted<T extends { userId: string | null; audience?: string }>(
    rows: T[],
    userId: string | null
): Promise<T[]> {
    const shared = await audienceReader(userId)(
        rows.filter((row) => row.userId === null),
        null
    );
    const kept = new Set(shared);
    return rows.filter((row) => row.userId !== null || kept.has(row));
}

/** One stored row as a chat credential, or null when it cannot serve a chat:
 *  a gateway with no endpoint, or a provider key with no secret. */
function credentialOf(
    row: StoredKey,
    source: KeySource,
    secret: string,
    oauth: Record<string, string> | null = null
): ChatCredential | null {
    const tracked = {
        keyId: row.id,
        keyName: row.name ?? "",
        limits: keyLimitsOf(row.limits),
        coolingUntil: row.coolingUntil ?? null,
        coolingReason: row.coolingReason ?? null
    };
    if (row.provider === GATEWAY_SLUG) {
        const config = readGatewayConfig(parseConfig(row.config));
        if (!config.baseUrl) return null;
        return {
            provider: row.provider,
            source,
            secret,
            baseUrl: config.baseUrl.replace(/\/+$/, ""),
            gatewayModel: config.model || null,
            ...tracked
        };
    }
    if (!secret) return null;
    return {
        provider: row.provider,
        source,
        secret,
        baseUrl: null,
        gatewayModel: null,
        workspaceId: row.provider === "anthropic" ? workspaceOf(row.config) : null,
        ...(oauth ? { oauth } : {}),
        ...tracked
    };
}

/**
 * A stored subscription login as the token a chat spends now: renewed first
 * when it is about to end, with the rotated login written back to its row.
 * A plain key passes through untouched.
 */
export async function unwrapLogin(
    row: StoredKey,
    secret: string
): Promise<{ secret: string; oauth: Record<string, string> | null }> {
    const login = readOAuthSecret(secret);
    if (!login) return { secret, oauth: null };
    const fresh = await freshLogin(row.id, row.provider, login, async (rotated) => {
        await prisma.userModelKey.update({
            where: { id: row.id },
            data: envelope(rotated, row.provider, parseConfig(row.config))
        });
    }, undefined, undefined, async () => {
        const latest = await prisma.userModelKey.findUnique({
            where: { id: row.id },
            select: { encryptedSecret: true, secretNonce: true, secretKeyId: true }
        });
        const read = latest ? readSecret({ ...row, ...latest }) : null;
        return read ? readOAuthSecret(read) : null;
    });
    return { secret: fresh.access, oauth: fresh.metadata ?? {} };
}

/** Best-effort, and after the fact: it is a note on a screen, not something a run
 *  should fail over. */
async function noteUsed(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await prisma.userModelKey
        .updateMany({ where: { id: { in: ids } }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
}

/**
 * The gateway, which is not a provider: it is an OpenAI-compatible endpoint in
 * front of whatever the owner already pays for, so it contributes a base URL and
 * two token limits as well as a key.
 *
 * The limits ride along because an endpoint publishes no catalog. Without them
 * the agent answers in 32000-token slices, which most models refuse outright,
 * and never compacts - the overflow check short-circuits on an undeclared window.
 */
function applyGateway(
    secrets: Record<string, string>,
    own: StoredKey[],
    instance: StoredKey[],
    used: string[]
): void {
    for (const keys of [own, instance]) {
        const picked = firstUsable(keys, GATEWAY_SLUG);
        if (!picked) continue;
        const config = readGatewayConfig(parseConfig(picked.row.config));
        if (!config.baseUrl) continue;
        writeGateway(secrets, config, picked.secret);
        used.push(picked.row.id);
        return;
    }
}

/** The five variables a gateway contributes, from one config. */
function writeGateway(
    secrets: Record<string, string>,
    config: ReturnType<typeof readGatewayConfig>,
    key: string | null
): void {
    secrets.OPENAI_COMPATIBLE_BASE_URL = config.baseUrl.replace(/\/+$/, "");
    // The token is frequently nothing: plenty of gateways accept unauthenticated
    // calls from inside the network, and the runtime still needs the variable.
    secrets.OPENAI_COMPATIBLE_API_KEY = key || "unused";
    if (config.model) secrets.OPENAI_COMPATIBLE_MODEL = config.model;
    if (config.context > 0) secrets.OPENAI_COMPATIBLE_CONTEXT = String(config.context);
    if (config.maxOutput > 0) secrets.OPENAI_COMPATIBLE_MAX_OUTPUT = String(config.maxOutput);
}

// ---------------------------------------------------------------------------
// Agent sign-ins
// ---------------------------------------------------------------------------

/**
 * The credentials a SESSION is handed: the model provider keys a run gets, plus
 * the sign-ins that no provider serves.
 *
 * One function rather than two calls at every site, because a session that got
 * one and not the other is a session that starts and then sits at a login prompt
 * - which looks from every screen exactly like an agent thinking hard.
 *
 * Null, as with a run's, means the store could not be read at all. An empty
 * object means it was read and holds nothing, and those two must not be reported
 * as each other: the first is a fault here, the second is somebody who has not
 * linked an account yet and can be told so.
 */
export async function sessionSecretsFor(
    userId: string | null
): Promise<Record<string, string> | null> {
    const secrets = await runSecretsFor(userId);
    if (secrets === null) return null;
    try {
        const own = userId ? await storedKeys(userId) : [];
        const instance = await instanceKeysFor(userId);
        const used: string[] = [];
        for (const signin of agentSignins()) {
            // A login kept in an account folder lives in its owner's home, which
            // nobody else's session mounts: only the person's own rows count.
            const picked =
                firstUsable(own, signin.slug) ??
                (signin.folder ? null : firstUsable(instance, signin.slug));
            if (!picked || !picked.secret) continue;
            secrets[signin.env] = (await unwrapLogin(picked.row, picked.secret)).secret;
            used.push(picked.row.id);
        }
        await noteUsed(used);
        return secrets;
    } catch {
        return null;
    }
}

/** The rows of one sign-in a person may spend, best first: their own, then the
 *  deployment's where it shares them and the login is not kept in a home. */
async function signinRows(userId: string, env: string): Promise<StoredKey[]> {
    const signin = agentSignins().find((entry) => entry.env === env);
    if (!signin) return [];
    const select = {
        id: true,
        provider: true,
        config: true,
        encryptedSecret: true,
        secretNonce: true,
        secretKeyId: true,
        name: true,
        limits: true,
        coolingUntil: true,
        coolingReason: true,
        audience: true
    } as const;
    const read = (owner: KeyOwner) =>
        prisma.userModelKey.findMany({
            where: { ...ownerWhere(owner), provider: signin.slug, ...spendable() },
            select,
            orderBy: [...BY_PRIORITY],
            take: 10
        });
    const own = await read(userId);
    if (own.length > 0 || signin.folder || !(await instanceKeysAreShared())) return readyFirst(own);
    return readyFirst(await audienceReader(userId)(await read(INSTANCE), null));
}

/**
 * The secret a session would sign one agent in with (`sessionSecretsFor`'s
 * choice for that variable), for something outside a session that runs the
 * same tool: a Polar Chat turn on the person's Claude subscription run on the
 * server. Null when nothing usable is stored or the store could not be read.
 */
export async function signinSecretFor(
    userId: string,
    env: string,
    accountId?: string
): Promise<string | null> {
    try {
        const rows = await signinRows(userId, env);
        // One named row of the sign-in (an account), else the first by priority.
        const picked = firstUsable(
            accountId ? rows.filter((row) => row.id === accountId) : rows,
            signinSlug(env)
        );
        if (!picked?.secret) return null;
        const secret = (await unwrapLogin(picked.row, picked.secret)).secret;
        await noteUsed([picked.row.id]);
        return secret;
    } catch {
        return null;
    }
}

/** Whether an account is cooling down now, so another is taken first. */
export async function accountCooling(accountId: string): Promise<boolean> {
    const row = await prisma.userModelKey.findUnique({
        where: { id: accountId },
        select: { coolingUntil: true }
    });
    return !!row?.coolingUntil && row.coolingUntil.getTime() > Date.now();
}

/** `coolingReason` of a sign-in the issuer refused for good: the person has to
 *  sign in again. Cleared by any write of a new secret. */
export const SIGNIN_EXPIRED_REASON = "signin";

/** A stored sign-in row as the renewal of its login reads it. */
export interface SigninRow {
    readonly id: string;
    /** The name the person gave the account. */
    readonly name: string;
    readonly provider: string;
    readonly config: string;
    readonly secret: string;
    /** The stored ciphertext: a write that names it only lands while nobody
     *  else has written the row since (compare-and-swap). */
    readonly cipher: Uint8Array;
    /** The row is flagged as needing a new sign-in. */
    readonly expired: boolean;
}

function toSigninRow(picked: { row: StoredKey; secret: string }): SigninRow {
    const { row } = picked;
    return {
        id: row.id,
        name: row.name ?? "",
        provider: row.provider,
        config: row.config,
        secret: picked.secret,
        cipher: row.encryptedSecret,
        expired:
            row.coolingReason === SIGNIN_EXPIRED_REASON &&
            !!row.coolingUntil &&
            row.coolingUntil > new Date()
    };
}

/** The sign-in row `signinSecretFor` would read, with what a renewal needs.
 *  `accountId` names one row of the sign-in instead of the first by priority. */
export async function signinRowFor(
    userId: string,
    env: string,
    accountId?: string
): Promise<SigninRow | null> {
    try {
        const rows = await signinRowsFor(userId, env);
        const row = accountId ? rows.find((entry) => entry.id === accountId) : rows[0];
        return row ?? null;
    } catch {
        return null;
    }
}

/** Every usable row of one sign-in, best first: each is its own account. */
export async function signinRowsFor(userId: string, env: string): Promise<SigninRow[]> {
    try {
        const slug = signinSlug(env);
        const rows: SigninRow[] = [];
        for (const row of await signinRows(userId, env)) {
            if (row.provider !== slug) continue;
            const secret = readSecret(row);
            if (secret) rows.push(toSigninRow({ row, secret }));
        }
        return rows;
    } catch {
        return [];
    }
}

/** Replace a sign-in's secret with its renewed one, only if the row still holds
 *  what `row` read. False when another write got there first. */
export async function rewriteSigninSecret(row: SigninRow, secret: string): Promise<boolean> {
    const written = await prisma.userModelKey.updateMany({
        where: { id: row.id, encryptedSecret: new Uint8Array(row.cipher) },
        data: {
            ...envelope(secret, row.provider, parseConfig(row.config)),
            coolingUntil: null,
            coolingReason: null
        }
    });
    return written.count > 0;
}

/** Flag a sign-in as expired: the status badge and the pickers read it. A new
 *  secret (`updateModelKey`, `rewriteSigninSecret`) clears it. */
export async function flagSigninExpired(id: string): Promise<void> {
    await prisma.userModelKey
        .update({
            where: { id },
            data: {
                coolingUntil: new Date(Date.now() + 10 * 365 * 24 * 3_600_000),
                coolingReason: SIGNIN_EXPIRED_REASON
            }
        })
        .catch(() => undefined);
}

/** Whether such a sign-in is stored, without reading any secret: what a
 *  picker asks before it offers something that would use it. */
export async function holdsSignin(userId: string, env: string): Promise<boolean> {
    try {
        return (await signinRows(userId, env)).length > 0;
    } catch {
        return false;
    }
}

/** The sign-in rows this owner holds, as the screen that lists them needs them.
 *  Separate from `listModelKeys` so neither screen has to know the other's rows
 *  are in the same table. */
export async function listAgentSignins(owner: KeyOwner): Promise<ModelKeyView[]> {
    const rows = await listModelKeys(owner);
    return rows.filter((row) => isSigninRow(row.provider));
}

/** The model provider keys this owner holds - everything `listModelKeys` returns
 *  that is not a sign-in. What the providers table on the keys screen shows. */
export async function listProviderKeys(owner: KeyOwner): Promise<ModelKeyView[]> {
    const rows = await listModelKeys(owner);
    return rows.filter((row) => !isSigninRow(row.provider));
}

/** Which sign-ins this person can actually spend - their own, and the
 *  deployment's where it shares them. By variable, which is what readiness is
 *  asked in. */
/**
 * Which account, by name, a session would actually sign each agent in with.
 *
 * The narrower question `signinEnvsFor` answers is "is there one". This one is
 * "whose, and called what" - which is what somebody handing a task to an agent
 * needs, because a deployment can hold accounts of its own and an account can
 * hold several, and until this existed the screen said nothing at all about
 * which of them was about to do the work.
 *
 * Own before the deployment's, which is the order they are actually spent in.
 */
/**
 * Every account that would sign an agent in, not only the one that wins.
 *
 * The picker lists these rather than listing tools, because a person can hold
 * three Claude subscriptions and a deployment can hold one of its own - and a
 * list of tools can only ever show one of the four, with no way to say which.
 *
 * Own before the deployment's, which is the order they are spent in.
 */
export async function signinOptionsFor(
    userId: string | null
): Promise<
    Array<{ id: string; env: string; name: string; identity: string | null; source: KeySource }>
> {
    const options: Array<{
        id: string;
        env: string;
        name: string;
        identity: string | null;
        source: KeySource;
    }> = [];
    try {
        const shared = await instanceKeysAreShared();
        const rows = await prisma.userModelKey.findMany({
            where: {
                AND: [
                    {
                        OR: [
                            ...(userId ? [{ userId }] : []),
                            ...(shared ? [{ userId: null, orgId: null }] : [])
                        ]
                    },
                    spendable()
                ]
            },
            select: {
                id: true,
                userId: true,
                provider: true,
                name: true,
                config: true,
                audience: true
            },
            orderBy: [...BY_PRIORITY]
        });
        const envOf = new Map(agentSignins().map((signin) => [signin.slug, signin.env]));
        for (const row of await sharedAdmitted(rows, userId)) {
            const env = envOf.get(row.provider);
            if (!env) continue;
            const config = parseConfig(row.config);
            options.push({
                id: row.id,
                env,
                name: row.name,
                identity: typeof config.email === "string" ? config.email : null,
                source: row.userId ? "own" : "instance"
            });
        }
    } catch {
        return options;
    }
    // Own first, since that is the order a session would spend them in.
    return options.sort((left, right) =>
        left.source === right.source ? 0 : left.source === "own" ? -1 : 1
    );
}

/**
 * The provider keys this person can hand a coding tool, one row per key.
 *
 * A tool that reads an API key (Claude Code, Codex, ...) was offered one only
 * while the person had no subscription linked for it: the moment one was, the
 * picker listed the subscriptions and nothing else, and somebody who wanted to
 * run Claude Code on their Anthropic key had no row to pick. Each key is its own
 * row, beside the subscriptions, and the session started on one is handed that
 * key and nothing else.
 */
export async function apiKeyOptionsFor(
    userId: string | null
): Promise<Array<{ id: string; env: string; name: string; source: KeySource }>> {
    const envOf = new Map(
        modelProviders()
            .filter((provider) => provider.slug !== GATEWAY_SLUG)
            .map((provider) => [provider.slug, provider.envVar])
    );
    try {
        const shared = await instanceKeysAreShared();
        const rows = await prisma.userModelKey.findMany({
            where: {
                AND: [
                    {
                        OR: [
                            ...(userId ? [{ userId }] : []),
                            ...(shared ? [{ userId: null, orgId: null }] : [])
                        ]
                    },
                    { provider: { in: [...envOf.keys()] } },
                    spendable()
                ]
            },
            select: { id: true, userId: true, provider: true, name: true, audience: true },
            orderBy: [...BY_PRIORITY]
        });
        return (await sharedAdmitted(rows, userId))
            .map((row) => ({
                id: row.id,
                env: envOf.get(row.provider) ?? "",
                name: row.name,
                source: (row.userId ? "own" : "instance") as KeySource
            }))
            .filter((row) => row.env)
            .sort((left, right) =>
                left.source === right.source ? 0 : left.source === "own" ? -1 : 1
            );
    } catch {
        return [];
    }
}

export async function signinAccountsFor(
    userId: string | null
): Promise<Map<string, { name: string; identity: string | null; source: KeySource }>> {
    const found = new Map<string, { name: string; identity: string | null; source: KeySource }>();
    try {
        const own = userId ? await storedKeys(userId) : [];
        const instance = await instanceKeysFor(userId);
        // The name and whose account it is are not on the row the resolver
        // returns, so the descriptive columns are read alongside it.
        const described = new Map(
            (
                await prisma.userModelKey.findMany({
                    where: { id: { in: [...own, ...instance].map((row) => row.id) } },
                    select: { id: true, name: true, config: true }
                })
            ).map((row) => [row.id, row])
        );
        for (const signin of agentSignins()) {
            const slug = signinSlug(signin.env);
            const mine = firstUsable(own, slug);
            const picked = mine ?? firstUsable(instance, slug);
            if (!picked) continue;
            const row = described.get(picked.row.id);
            const config = row ? parseConfig(row.config) : {};
            const email = typeof config.email === "string" ? config.email : null;
            found.set(signin.env, {
                name: row?.name ?? "an account",
                identity: email,
                source: mine ? "own" : "instance"
            });
        }
    } catch {
        return found;
    }
    return found;
}

export async function signinEnvsFor(userId: string | null): Promise<Set<string>> {
    const found = new Set<string>();
    try {
        const own = userId ? await storedKeys(userId) : [];
        const instance = await instanceKeysFor(userId);
        for (const signin of agentSignins()) {
            const slug = signinSlug(signin.env);
            if (firstUsable(own, slug) ?? firstUsable(instance, slug)) found.add(signin.env);
        }
    } catch {
        return found;
    }
    return found;
}

/**
 * The secret behind one stored account, for a session that named it.
 *
 * Scoped to what the person could actually spend: their own rows, and the
 * deployment's where it shares them. An id that is neither is not "not found by
 * accident" - it is a row belonging to somebody else, and the answer is the same
 * as for one that does not exist.
 */
export async function secretForAccount(
    userId: string | null,
    accountId: string
): Promise<{
    env: string;
    secret: string;
    /** A provider's API key rather than a tool's own sign-in. */
    apiKey: boolean;
    /** What travels with that key and nothing else (an Anthropic workspace). */
    extra: Record<string, string>;
} | null> {
    try {
        const shared = await instanceKeysAreShared();
        const row = await prisma.userModelKey.findFirst({
            where: {
                AND: [
                    { id: accountId },
                    {
                        OR: [
                            ...(userId ? [{ userId }] : []),
                            ...(shared ? [{ userId: null, orgId: null }] : [])
                        ]
                    },
                    spendable()
                ]
            },
            select: {
                id: true,
                userId: true,
                provider: true,
                config: true,
                encryptedSecret: true,
                secretNonce: true,
                secretKeyId: true,
                audience: true
            }
        });
        if (!row) return null;
        if ((await sharedAdmitted([row], userId)).length === 0) return null;
        const held = agentSignins().find((entry) => entry.slug === row.provider);
        // A login kept in an account folder is only in its owner's home.
        if (held?.folder && row.userId !== userId) return null;
        const signin = held?.env;
        const provider = signin
            ? null
            : modelProviders().find(
                  (entry) => entry.slug === row.provider && entry.slug !== GATEWAY_SLUG
              );
        const env = signin ?? provider?.envVar;
        if (!env) return null;
        const secret = readSecret(row);
        if (!secret) return null;
        await noteUsed([row.id]);
        const extra: Record<string, string> = {};
        if (provider?.slug === "anthropic") applyWorkspace(extra, row);
        return { env, secret, apiKey: !!provider, extra };
    } catch {
        return null;
    }
}
