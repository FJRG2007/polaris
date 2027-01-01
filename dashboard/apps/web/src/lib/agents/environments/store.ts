/**
 * Where Code environments are kept (`AgentEnvironment`), and the only code that
 * reads or writes them. Every query names whose rows it may touch: a person's
 * own environments, and the organization's, which everybody may use and only
 * an administrator or a holder of `agents.environments` may change.
 *
 * Secrets are one envelope sealed with the master key (`encryptCredentials`,
 * the helper every stored credential in Polaris uses), and network secrets
 * another, beside the hosts and headers they are bound to. Nothing here
 * returns a secret's value to a caller: views carry the names (and a network
 * secret's host and header) only, and the values are opened in exactly one
 * place, `environmentForBoot` - variable secrets for the session's container,
 * network secrets for its egress proxy and nothing else.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { CredentialDecryptError, decryptCredentials, encryptCredentials } from "@polaris/storage";
import * as schema from "./schema";

/** Who is asking, and whether they may keep the organization's environments. */
export interface EnvironmentActor {
    readonly userId: string;
    readonly manageOrganization: boolean;
    /** The workspace shelf whose organization environments this actor sees and
     *  makes: an organization's, or null for the personal one. Absent sees every
     *  shelf's (the API and the MCP tools). */
    readonly orgId?: string | null;
    /** Read here for an actor with no shelf: the organizations it is in, and
     *  those whose environments its role there lets it change. */
    readonly memberOf?: readonly string[];
    readonly managerOf?: readonly string[];
}

/** One environment as a screen or an API answer shows it. Never a secret's value. */
export interface EnvironmentView {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly scope: schema.EnvironmentScope;
    readonly networkAccess: schema.NetworkAccess;
    readonly allowedHosts: string[];
    readonly allowPackageManagers: boolean;
    readonly allowMcpServers: boolean;
    /** The variables as `.env` text. */
    readonly variables: string;
    readonly secretNames: string[];
    /** Network secrets: name, host, header and prefix. Never the value. */
    readonly networkSecrets: schema.NetworkSecretMeta[];
    readonly setupScript: string;
    readonly repositories: string[];
    /** Whether this is the person's default. */
    readonly isDefault: boolean;
    /** Whether the person asking may change it. */
    readonly canEdit: boolean;
    readonly updatedAt: string;
}

export type StoreRefusal =
    | { readonly problem: "issues"; readonly issues: schema.EnvironmentIssue[] }
    | { readonly problem: "notFound" }
    | { readonly problem: "forbidden" }
    | { readonly problem: "tooMany" }
    | { readonly problem: "nameTaken" }
    | { readonly problem: "secretsUnreadable" }
    | { readonly problem: "inUse"; readonly count: number };

const VIEW_SELECT = {
    id: true,
    ownerId: true,
    scope: true,
    name: true,
    description: true,
    networkAccess: true,
    allowedHosts: true,
    allowPackageManagers: true,
    allowMcpServers: true,
    variables: true,
    secretNames: true,
    networkSecrets: true,
    setupScript: true,
    repositories: true,
    updatedAt: true,
    orgId: true
} as const;

type ViewRow = Prisma.AgentEnvironmentGetPayload<{ select: typeof VIEW_SELECT }>;

/** The organization environments of one workspace shelf, or, when none is
 *  named, those of no organization and of the ones the person is in. */
function sharedOn(orgId: string | null | undefined, memberOf: readonly string[] = []): Prisma.AgentEnvironmentWhereInput {
    return orgId === undefined
        ? { scope: "organization", ownerId: null, OR: [{ orgId: null }, { orgId: { in: [...memberOf] } }] }
        : { scope: "organization", ownerId: null, orgId };
}

async function organizationsOf(userId: string): Promise<string[]> {
    const rows = await prisma.organization.findMany({
        where: { OR: [{ ownerId: userId }, { members: { some: { userId, restricted: false } } }] },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

/** An actor with no shelf (a key, a tool call) with its organizations read. */
async function placed(actor: EnvironmentActor): Promise<EnvironmentActor> {
    if (actor.orgId !== undefined || actor.memberOf) return actor;
    const memberOf = await organizationsOf(actor.userId);
    if (!actor.manageOrganization || memberOf.length === 0) return { ...actor, memberOf, managerOf: [] };
    const [{ orgAccess }, { hasOrgPermission }, user] = await Promise.all([
        import("@/lib/workspace-host"),
        import("@polaris/core"),
        prisma.user.findUnique({ where: { id: actor.userId }, select: { isAdmin: true } })
    ]);
    const roles = await Promise.all(
        memberOf.map((orgId) => orgAccess({ id: actor.userId, isAdmin: user?.isAdmin ?? false }, orgId))
    );
    const managerOf = memberOf.filter((_, at) => {
        const role = roles[at];
        return role ? hasOrgPermission(role.permissions, "agents.manage") : false;
    });
    return { ...actor, memberOf, managerOf };
}

/** The rows a person may use: their own, on every shelf, and the organization's
 *  of the shelf they are on. */
function visibleTo(userId: string, orgId?: string | null, memberOf?: readonly string[]): Prisma.AgentEnvironmentWhereInput {
    return { OR: [{ ownerId: userId }, sharedOn(orgId, memberOf)] };
}

function scopeOf(value: string): schema.EnvironmentScope {
    return value === "organization" ? "organization" : "personal";
}

function accessOf(value: string): schema.NetworkAccess {
    return (schema.NETWORK_ACCESS as readonly string[]).includes(value) ? (value as schema.NetworkAccess) : "none";
}

/** Plain variables as stored: only string values, which is all that is ever written. */
export function variablesOf(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string"
        )
    );
}

/** Network secrets' descriptions as stored: only well-formed entries, which is
 *  all that is ever written. Never a value - those are sealed apart. */
export function networkMetaOf(value: unknown): schema.NetworkSecretMeta[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry: unknown) => {
        if (!entry || typeof entry !== "object") return [];
        const { name, host, header, prefix } = entry as Record<string, unknown>;
        if (typeof name !== "string" || typeof host !== "string" || typeof header !== "string") return [];
        return [{ name, host, header, prefix: typeof prefix === "string" ? prefix : "" }];
    });
}

function canEdit(actor: EnvironmentActor, row: { ownerId: string | null; scope: string; orgId: string | null }): boolean {
    if (row.scope !== "organization") return row.ownerId === actor.userId;
    if (row.ownerId !== null || !actor.manageOrganization) return false;
    return actor.orgId !== undefined || !row.orgId || (actor.managerOf ?? []).includes(row.orgId);
}

function viewOf(actor: EnvironmentActor, row: ViewRow, defaultId: string | null): EnvironmentView {
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        scope: scopeOf(row.scope),
        networkAccess: accessOf(row.networkAccess),
        allowedHosts: row.allowedHosts,
        allowPackageManagers: row.allowPackageManagers,
        allowMcpServers: row.allowMcpServers,
        variables: schema.formatEnvText(variablesOf(row.variables)),
        secretNames: row.secretNames,
        networkSecrets: networkMetaOf(row.networkSecrets),
        setupScript: row.setupScript,
        repositories: row.repositories,
        isDefault: row.id === defaultId,
        canEdit: canEdit(actor, row),
        updatedAt: row.updatedAt.toISOString()
    };
}

async function defaultIdOf(userId: string): Promise<string | null> {
    const row = await prisma.agentEnvironmentDefault.findUnique({
        where: { userId },
        select: { environmentId: true }
    });
    return row?.environmentId ?? null;
}

function sealSecrets(secrets: Record<string, string>) {
    if (Object.keys(secrets).length === 0)
        return { encryptedSecrets: null, secretsNonce: null, secretsKeyId: null, secretNames: [] as string[] };
    const blob = encryptCredentials(secrets, loadEnv().POLARIS_MASTER_KEY);
    return {
        encryptedSecrets: new Uint8Array(blob.ciphertext),
        secretsNonce: new Uint8Array(blob.nonce),
        secretsKeyId: blob.keyId,
        secretNames: Object.keys(secrets).sort()
    };
}

/** Network secrets sealed in their own envelope, their descriptions beside it. */
function sealNetworkSecrets(meta: readonly schema.NetworkSecretMeta[], values: Record<string, string>) {
    const described = meta.map((entry) => ({ name: entry.name, host: entry.host, header: entry.header, prefix: entry.prefix }));
    if (described.length === 0)
        return { networkSecrets: [], encryptedNetworkSecrets: null, networkSecretsNonce: null, networkSecretsKeyId: null };
    const blob = encryptCredentials(values, loadEnv().POLARIS_MASTER_KEY);
    return {
        networkSecrets: described,
        encryptedNetworkSecrets: new Uint8Array(blob.ciphertext),
        networkSecretsNonce: new Uint8Array(blob.nonce),
        networkSecretsKeyId: blob.keyId
    };
}

/** The stored network secrets' values by name, opened; null when they cannot be. */
export function openNetworkSecrets(row: {
    encryptedNetworkSecrets: Uint8Array | null;
    networkSecretsNonce: Uint8Array | null;
    networkSecretsKeyId: string | null;
}): Record<string, string> | null {
    return openSecrets({
        encryptedSecrets: row.encryptedNetworkSecrets,
        secretsNonce: row.networkSecretsNonce,
        secretsKeyId: row.networkSecretsKeyId
    });
}

/**
 * The stored secrets, opened. Null when the envelope cannot be opened (the
 * master key changed): never an empty set in its place, which would quietly
 * start sessions without them.
 */
export function openSecrets(row: {
    encryptedSecrets: Uint8Array | null;
    secretsNonce: Uint8Array | null;
    secretsKeyId: string | null;
}): Record<string, string> | null {
    if (!row.encryptedSecrets || !row.secretsNonce || !row.secretsKeyId) return {};
    try {
        const opened = decryptCredentials<Record<string, unknown>>(
            {
                ciphertext: Buffer.from(row.encryptedSecrets),
                nonce: Buffer.from(row.secretsNonce),
                keyId: row.secretsKeyId
            },
            loadEnv().POLARIS_MASTER_KEY
        );
        return variablesOf(opened);
    } catch (caught) {
        if (caught instanceof CredentialDecryptError) return null;
        throw caught;
    }
}

const MOST_LISTED = schema.PERSONAL_MOST + schema.ORGANIZATION_MOST;

/** The environments a person may use, theirs first, then the organization's, by name. */
export async function listEnvironments(given: EnvironmentActor): Promise<EnvironmentView[]> {
    const actor = await placed(given);
    const [rows, defaultId] = await Promise.all([
        prisma.agentEnvironment.findMany({
            where: visibleTo(actor.userId, actor.orgId, actor.memberOf),
            select: VIEW_SELECT,
            orderBy: [{ scope: "desc" }, { name: "asc" }],
            take: MOST_LISTED
        }),
        defaultIdOf(actor.userId)
    ]);
    return rows.map((row) => viewOf(actor, row, defaultId));
}

/** One environment the person may use, or null - the same for missing and not theirs. */
export async function getEnvironment(given: EnvironmentActor, id: string): Promise<EnvironmentView | null> {
    const actor = await placed(given);
    const [row, defaultId] = await Promise.all([
        prisma.agentEnvironment.findFirst({ where: { id, ...visibleTo(actor.userId, actor.orgId, actor.memberOf) }, select: VIEW_SELECT }),
        defaultIdOf(actor.userId)
    ]);
    return row ? viewOf(actor, row, defaultId) : null;
}

/** A row the actor may change, with its sealed secrets, or the reason not. */
const SEALED_SELECT = {
    ...VIEW_SELECT,
    encryptedSecrets: true,
    secretsNonce: true,
    secretsKeyId: true,
    encryptedNetworkSecrets: true,
    networkSecretsNonce: true,
    networkSecretsKeyId: true
} as const;
type SealedRow = Prisma.AgentEnvironmentGetPayload<{ select: typeof SEALED_SELECT }>;

async function editable(
    given: EnvironmentActor,
    id: string
): Promise<{ row: SealedRow } | { problem: "notFound" } | { problem: "forbidden" }> {
    const actor = await placed(given);
    const row = await prisma.agentEnvironment.findFirst({
        where: { id, ...visibleTo(actor.userId, actor.orgId, actor.memberOf) },
        select: SEALED_SELECT
    });
    if (!row) return { problem: "notFound" };
    if (!canEdit(actor, row)) return { problem: "forbidden" };
    return { row };
}

/** Why this person may not change one environment, or null when they may. */
export async function environmentRefusal(
    actor: EnvironmentActor,
    id: string
): Promise<{ problem: "notFound" } | { problem: "forbidden" } | null> {
    const found = await editable(actor, id);
    return "problem" in found ? found : null;
}

/** A name already used where this one would go, ignoring case. */
async function nameTaken(
    actor: EnvironmentActor,
    scope: schema.EnvironmentScope,
    name: string,
    except: string | null
): Promise<boolean> {
    const clash = await prisma.agentEnvironment.findFirst({
        where: {
            name: { equals: name, mode: "insensitive" },
            ...(scope === "organization" ? sharedOn(actor.orgId, actor.memberOf) : { ownerId: actor.userId }),
            ...(except ? { id: { not: except } } : {})
        },
        select: { id: true }
    });
    return clash !== null;
}

function uniqueViolation(caught: unknown): boolean {
    return caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002";
}

/** A secret and a variable may not share a name: one would silently replace the other. */
function clashIssues(variables: Record<string, string>, secrets: Record<string, string>): schema.EnvironmentIssue[] {
    return Object.keys(secrets)
        .filter((name) => Object.prototype.hasOwnProperty.call(variables, name))
        .map((name) => ({ field: "secrets" as const, at: name, problem: "duplicate" as const }));
}

/** Create one. An organization one only for somebody who may keep them. */
export async function createEnvironment(
    given: EnvironmentActor,
    input: unknown
): Promise<{ view: EnvironmentView } | StoreRefusal> {
    const actor = await placed(given);
    const valid = schema.validateEnvironment(input);
    if (!valid.ok) return { problem: "issues", issues: valid.issues };
    const value = valid.value;
    if (value.scope === "organization" && !actor.manageOrganization) return { problem: "forbidden" };
    const secrets = schema.mergeSecrets({}, value.secretChanges);
    if (!secrets) return { problem: "issues", issues: [{ field: "secrets", problem: "tooMany" }] };
    const clashes = clashIssues(value.variables, secrets);
    if (clashes.length > 0) return { problem: "issues", issues: clashes };
    const network = schema.mergeNetworkSecrets({ meta: [], values: {} }, value.networkSecretChanges);
    if ("issues" in network) return { problem: "issues", issues: network.issues };
    const networkIssues = schema.networkSecretsIssues(network.meta, value);
    if (networkIssues.length > 0) return { problem: "issues", issues: networkIssues };
    const count = await prisma.agentEnvironment.count({
        where: value.scope === "organization" ? sharedOn(actor.orgId, actor.memberOf) : { ownerId: actor.userId }
    });
    if (count >= (value.scope === "organization" ? schema.ORGANIZATION_MOST : schema.PERSONAL_MOST))
        return { problem: "tooMany" };
    if (await nameTaken(actor, value.scope, value.name, null)) return { problem: "nameTaken" };
    try {
        const row = await prisma.agentEnvironment.create({
            data: {
                ownerId: value.scope === "organization" ? null : actor.userId,
                orgId: value.scope === "organization" ? (actor.orgId ?? null) : null,
                scope: value.scope,
                name: value.name,
                description: value.description,
                networkAccess: value.networkAccess,
                allowedHosts: value.allowedHosts,
                allowPackageManagers: value.allowPackageManagers,
                allowMcpServers: value.allowMcpServers,
                variables: value.variables,
                setupScript: value.setupScript,
                repositories: value.repositories,
                ...sealSecrets(secrets),
                ...sealNetworkSecrets(network.meta, network.values)
            },
            select: VIEW_SELECT
        });
        return { view: viewOf(actor, row, await defaultIdOf(actor.userId)) };
    } catch (caught) {
        if (uniqueViolation(caught)) return { problem: "nameTaken" };
        throw caught;
    }
}

/**
 * Change one, whole: the form sends every field, and secrets as changes. The
 * scope never moves - an environment the organization relies on does not
 * become somebody's own by an edit, nor the other way round.
 */
export async function updateEnvironment(
    given: EnvironmentActor,
    id: string,
    input: unknown
): Promise<{ view: EnvironmentView } | StoreRefusal> {
    const actor = await placed(given);
    const valid = schema.validateEnvironment(input);
    if (!valid.ok) return { problem: "issues", issues: valid.issues };
    const found = await editable(actor, id);
    if ("problem" in found) return found;
    const { row } = found;
    const value = valid.value;
    const scope = scopeOf(row.scope);
    const changesSecrets =
        Object.keys(value.secretChanges.set).length > 0 || value.secretChanges.remove.length > 0;
    let sealed: ReturnType<typeof sealSecrets> | null = null;
    let names = row.secretNames;
    if (changesSecrets) {
        const stored = openSecrets(row);
        if (stored === null) return { problem: "secretsUnreadable" };
        const merged = schema.mergeSecrets(stored, value.secretChanges);
        if (!merged) return { problem: "issues", issues: [{ field: "secrets", problem: "tooMany" }] };
        sealed = sealSecrets(merged);
        names = sealed.secretNames;
    }
    const clashes = clashIssues(value.variables, Object.fromEntries(names.map((name) => [name, ""])));
    if (clashes.length > 0) return { problem: "issues", issues: clashes };
    // Network secrets: opened only when they change, and checked whole either
    // way - a narrower network can leave a stored one bound to a host the
    // session no longer reaches, which is refused rather than kept unused.
    const changesNetwork =
        value.networkSecretChanges.set.length > 0 || value.networkSecretChanges.remove.length > 0;
    let networkSealed: ReturnType<typeof sealNetworkSecrets> | null = null;
    let networkMeta = networkMetaOf(row.networkSecrets);
    if (changesNetwork) {
        const stored = openNetworkSecrets(row);
        if (stored === null) return { problem: "secretsUnreadable" };
        const merged = schema.mergeNetworkSecrets({ meta: networkMeta, values: stored }, value.networkSecretChanges);
        if ("issues" in merged) return { problem: "issues", issues: merged.issues };
        networkSealed = sealNetworkSecrets(merged.meta, merged.values);
        networkMeta = merged.meta;
    }
    const networkIssues = schema.networkSecretsIssues(networkMeta, value);
    if (networkIssues.length > 0) return { problem: "issues", issues: networkIssues };
    if (value.name.toLowerCase() !== row.name.toLowerCase() && (await nameTaken(actor, scope, value.name, id)))
        return { problem: "nameTaken" };
    try {
        const updated = await prisma.agentEnvironment.update({
            where: { id: row.id },
            data: {
                name: value.name,
                description: value.description,
                networkAccess: value.networkAccess,
                allowedHosts: value.allowedHosts,
                allowPackageManagers: value.allowPackageManagers,
                allowMcpServers: value.allowMcpServers,
                variables: value.variables,
                setupScript: value.setupScript,
                repositories: value.repositories,
                ...(sealed ?? {}),
                ...(networkSealed ?? {})
            },
            select: VIEW_SELECT
        });
        return { view: viewOf(actor, updated, await defaultIdOf(actor.userId)) };
    } catch (caught) {
        if (uniqueViolation(caught)) return { problem: "nameTaken" };
        throw caught;
    }
}

/**
 * Delete one. Refused while a session that has not ended runs in it: that
 * session would come back up on its next start with no policy at all, which
 * is the one way a restricted session could ever end up unrestricted.
 */
export async function deleteEnvironment(actor: EnvironmentActor, id: string): Promise<{ deleted: true } | StoreRefusal> {
    const found = await editable(actor, id);
    if ("problem" in found) return found;
    const live = await prisma.agentSession.count({
        where: { environmentId: id, state: { notIn: ["stopped", "failed"] } }
    });
    if (live > 0) return { problem: "inUse", count: live };
    await prisma.agentEnvironment.delete({ where: { id } });
    return { deleted: true };
}

/** The first name "<name> (copy)", "<name> (copy 2)", ... not yet used. */
export function copyName(name: string, taken: readonly string[]): string {
    const used = new Set(taken.map((entry) => entry.toLowerCase()));
    const base = name.slice(0, schema.NAME_MAX - 10);
    for (let n = 1; n < 1000; n += 1) {
        const candidate = n === 1 ? `${base} (copy)` : `${base} (copy ${n})`;
        if (!used.has(candidate.toLowerCase())) return candidate;
    }
    return `${base} (${Date.now()})`.slice(0, schema.NAME_MAX);
}

/**
 * A copy, as the person's own unless they may keep the organization's and the
 * original is one. Secrets come along only from an environment the person may
 * edit: copying the organization's secrets into a personal one would hand
 * them to whoever can change that one's network.
 */
export async function duplicateEnvironment(
    given: EnvironmentActor,
    id: string
): Promise<{ view: EnvironmentView } | StoreRefusal> {
    const actor = await placed(given);
    const row = await prisma.agentEnvironment.findFirst({
        where: { id, ...visibleTo(actor.userId, actor.orgId, actor.memberOf) },
        select: SEALED_SELECT
    });
    if (!row) return { problem: "notFound" };
    const scope: schema.EnvironmentScope = row.scope === "organization" && actor.manageOrganization ? "organization" : "personal";
    const mayCarrySecrets = canEdit(actor, row);
    const siblings = await prisma.agentEnvironment.findMany({
        where: scope === "organization" ? sharedOn(actor.orgId, actor.memberOf) : { ownerId: actor.userId },
        select: { name: true },
        take: schema.ORGANIZATION_MOST + 1
    });
    if (siblings.length >= (scope === "organization" ? schema.ORGANIZATION_MOST : schema.PERSONAL_MOST))
        return { problem: "tooMany" };
    const secrets = mayCarrySecrets ? openSecrets(row) : {};
    if (secrets === null) return { problem: "secretsUnreadable" };
    const networkValues = mayCarrySecrets ? openNetworkSecrets(row) : {};
    if (networkValues === null) return { problem: "secretsUnreadable" };
    const networkMeta = mayCarrySecrets ? networkMetaOf(row.networkSecrets).filter((entry) => entry.name in networkValues) : [];
    try {
        const created = await prisma.agentEnvironment.create({
            data: {
                ownerId: scope === "organization" ? null : actor.userId,
                orgId: scope === "organization" ? (actor.orgId ?? null) : null,
                scope,
                name: copyName(row.name, siblings.map((entry) => entry.name)),
                description: row.description,
                networkAccess: row.networkAccess,
                allowedHosts: row.allowedHosts,
                allowPackageManagers: row.allowPackageManagers,
                allowMcpServers: row.allowMcpServers,
                variables: variablesOf(row.variables),
                setupScript: row.setupScript,
                repositories: row.repositories,
                ...sealSecrets(secrets),
                ...sealNetworkSecrets(networkMeta, networkValues)
            },
            select: VIEW_SELECT
        });
        return { view: viewOf(actor, created, await defaultIdOf(actor.userId)) };
    } catch (caught) {
        if (uniqueViolation(caught)) return { problem: "nameTaken" };
        throw caught;
    }
}

/** Make one the person's default, or clear it with null. */
export async function setDefaultEnvironment(
    given: EnvironmentActor,
    id: string | null
): Promise<{ ok: true } | StoreRefusal> {
    const actor = await placed(given);
    if (id === null) {
        await prisma.agentEnvironmentDefault.deleteMany({ where: { userId: actor.userId } });
        return { ok: true };
    }
    const row = await prisma.agentEnvironment.findFirst({ where: { id, ...visibleTo(actor.userId, actor.orgId, actor.memberOf) }, select: { id: true } });
    if (!row) return { problem: "notFound" };
    await prisma.agentEnvironmentDefault.upsert({
        where: { userId: actor.userId },
        create: { userId: actor.userId, environmentId: id },
        update: { environmentId: id }
    });
    return { ok: true };
}

/**
 * The environment a new session starts in, in one query: the one named (by id
 * or by name), else the person's own environment for this repository, else
 * the organization's for it, else their default, else none. A name or id
 * that is not one they may use is refused rather than ignored.
 */
export async function environmentForStart(
    userId: string,
    want: { readonly explicit: string | null; readonly repository: string | null },
    /** The workspace shelf the session starts on; absent considers every shelf's. */
    orgId?: string | null
): Promise<{ id: string | null } | { problem: "notFound" }> {
    const explicit = want.explicit?.trim() || null;
    const repository = want.repository?.toLowerCase() || null;
    const isId = explicit !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(explicit);
    const wanted: Prisma.AgentEnvironmentWhereInput[] = explicit
        ? [isId ? { id: explicit.toLowerCase() } : { name: { equals: explicit, mode: "insensitive" } }]
        : [
              ...(repository ? [{ repositories: { has: repository } }] : []),
              { defaults: { some: { userId } } }
          ];
    const memberOf = orgId === undefined ? await organizationsOf(userId) : undefined;
    const rows = await prisma.agentEnvironment.findMany({
        where: { AND: [visibleTo(userId, orgId, memberOf), { OR: wanted }] },
        select: { id: true, ownerId: true, name: true, repositories: true, defaults: { where: { userId }, select: { userId: true } } },
        orderBy: { createdAt: "asc" },
        take: 20
    });
    if (explicit) {
        // A personal one wins over the organization's of the same name.
        const chosen = rows.find((row) => row.ownerId === userId) ?? rows[0];
        return chosen ? { id: chosen.id } : { problem: "notFound" };
    }
    const forRepo = repository ? rows.filter((row) => row.repositories.includes(repository)) : [];
    const chosen =
        forRepo.find((row) => row.ownerId === userId) ??
        forRepo[0] ??
        rows.find((row) => row.defaults.length > 0);
    return { id: chosen?.id ?? null };
}

/**
 * The environment a session runs in when whoever started it did not say: a
 * session started from another (a fork, a child an agent asked for) runs in
 * its parent's, so a network-restricted agent can never start an unrestricted
 * helper; any other runs in what `environmentForStart` picks for its person
 * and repository, the same rule the Code screen applies. A session that
 * already names one (null included, which is "none") keeps it, and only a
 * container session takes one at all. Never throws: an environment that cannot
 * be read starts the session in none, said in the log, rather than not at all.
 */
export async function defaultEnvironmentFor(input: {
    readonly startedById: string;
    readonly repoId: string | null;
    readonly place: string;
    readonly parentId?: string | null;
    readonly environmentId?: string | null;
    readonly orgId?: string | null;
}): Promise<string | null> {
    if (input.place !== "local") return null;
    if (input.environmentId !== undefined) return input.environmentId;
    try {
        if (input.parentId) {
            const parent = await prisma.agentSession.findUnique({
                where: { id: input.parentId },
                select: { environmentId: true }
            });
            return parent?.environmentId ?? null;
        }
        const repo = input.repoId
            ? await prisma.agentRepo.findUnique({ where: { id: input.repoId }, select: { repoFullName: true } })
            : null;
        const picked = await environmentForStart(
            input.startedById,
            { explicit: null, repository: repo?.repoFullName ?? null },
            input.orgId
        );
        return "id" in picked ? picked.id : null;
    } catch (error) {
        console.error("[environments] default environment not read", error instanceof Error ? error.message : error);
        return null;
    }
}

/** Everything a session's boot needs from its environment, secrets opened. */
export interface BootEnvironment {
    readonly id: string;
    readonly name: string;
    readonly networkAccess: schema.NetworkAccess;
    readonly allowedHosts: readonly string[];
    readonly allowPackageManagers: boolean;
    readonly allowMcpServers: boolean;
    readonly variables: Readonly<Record<string, string>>;
    readonly secrets: Readonly<Record<string, string>>;
    /** Network secrets with their values, for the egress proxy alone. */
    readonly networkSecrets: readonly (schema.NetworkSecretMeta & { readonly value: string })[];
    readonly setupScript: string;
    /** The owner's MCP server addresses, read only when they can matter. */
    readonly mcpUrls: readonly string[];
}

/** Why a session's environment could not be applied. Said on the session as it is. */
export class EnvironmentRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "EnvironmentRefusal";
    }
}

/**
 * A session's environment as it is now, in one query (the session and its
 * environment together), or null when it runs in none. Read on every start,
 * so an edit reaches it the next time it starts. Refuses - so the session
 * does not start - when the environment is no longer one its person may use or
 * its secrets cannot be opened: starting without them would be starting in a
 * different environment from the one it says.
 */
export async function environmentForBoot(sessionId: string, ownerId: string | null): Promise<BootEnvironment | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            environmentId: true,
            environment: {
                select: {
                    id: true,
                    ownerId: true,
                    scope: true,
                    name: true,
                    networkAccess: true,
                    allowedHosts: true,
                    allowPackageManagers: true,
                    allowMcpServers: true,
                    variables: true,
                    encryptedSecrets: true,
                    secretsNonce: true,
                    secretsKeyId: true,
                    networkSecrets: true,
                    encryptedNetworkSecrets: true,
                    networkSecretsNonce: true,
                    networkSecretsKeyId: true,
                    setupScript: true
                }
            }
        }
    });
    if (!row?.environmentId) return null;
    const environment = row.environment;
    if (!environment) {
        // i18n-ignore shown on the session through readableFailure, as every start refusal is
        throw new EnvironmentRefusal("The environment this session runs in was deleted. Pick another one for it and start it again.");
    }
    const usable = environment.scope === "organization" ? environment.ownerId === null : environment.ownerId === ownerId;
    if (!usable) {
        // i18n-ignore as above
        throw new EnvironmentRefusal("This session's environment is not one its owner may use any more. Pick another one for it.");
    }
    const secrets = openSecrets(environment);
    const networkValues = openNetworkSecrets(environment);
    if (secrets === null || networkValues === null) {
        // i18n-ignore as above
        throw new EnvironmentRefusal(`The secrets of the environment "${environment.name}" could not be opened, so the session was not started. Enter them again in Polar settings > Environments.`);
    }
    const access = accessOf(environment.networkAccess);
    const mcpUrls =
        access === "limited" && environment.allowMcpServers && ownerId
            ? (
                  await prisma.polarConnector.findMany({
                      where: { ownerId, enabled: true },
                      select: { url: true },
                      take: 200
                  })
              ).map((entry) => entry.url)
            : [];
    return {
        id: environment.id,
        name: environment.name,
        networkAccess: access,
        allowedHosts: environment.allowedHosts.filter((host) => schema.hostProblem(host) === null),
        allowPackageManagers: environment.allowPackageManagers,
        allowMcpServers: environment.allowMcpServers,
        variables: variablesOf(environment.variables),
        secrets,
        networkSecrets: networkMetaOf(environment.networkSecrets).flatMap((entry) =>
            networkValues[entry.name] !== undefined ? [{ ...entry, value: networkValues[entry.name]! }] : []
        ),
        setupScript: environment.setupScript,
        mcpUrls
    };
}

/** The environment a session runs in, for its details. Its starter's own sessions only. */
export async function sessionEnvironment(
    userId: string,
    sessionId: string
): Promise<{ environmentId: string | null; place: string; state: string } | null> {
    const row = await prisma.agentSession.findFirst({
        where: { id: sessionId, startedById: userId },
        select: { environmentId: true, place: true, state: true }
    });
    return row;
}

/**
 * Move a session to another environment, or to none. It reaches the session
 * the next time its machine starts; the running one keeps what it started with.
 */
export async function setSessionEnvironment(
    userId: string,
    sessionId: string,
    environmentId: string | null
): Promise<{ ok: true } | StoreRefusal | { problem: "notContainer" }> {
    const session = await prisma.agentSession.findFirst({
        where: { id: sessionId, startedById: userId },
        select: { id: true, place: true, orgId: true }
    });
    if (!session) return { problem: "notFound" };
    if (environmentId !== null) {
        if (session.place !== "local") return { problem: "notContainer" };
        const visible = await prisma.agentEnvironment.findFirst({
            where: { id: environmentId, ...visibleTo(userId, session.orgId) },
            select: { id: true }
        });
        if (!visible) return { problem: "notFound" };
    }
    await prisma.agentSession.update({ where: { id: session.id }, data: { environmentId } });
    return { ok: true };
}
