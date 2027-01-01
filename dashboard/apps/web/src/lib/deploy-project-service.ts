/**
 * Everything a project has that is not a service: its identity, who is on it,
 * what reports its deploys, what may act on it through the API, and how it
 * behaves.
 *
 * Authorization is not done here - the caller resolves it through
 * deploy-project-access and passes the project owner's id in as `ownerId`, so
 * this module never has to re-derive who is allowed and there is exactly one
 * place that answers that question.
 */

import { resolveNamedAccount } from "@/lib/people-search";
import { prisma } from "@polaris/db";
import { createApiKey } from "@polaris/auth";
import { pullUrls } from "@/lib/forges/access";
import { contactLines } from "@/lib/privacy-service";
import { readsOrgWhere } from "@/lib/orgs/org-service";
import { linksOfLayout, slugify } from "@polaris/deploy";
import { redactSource } from "@/lib/deploy/redact-source";
import { getCapabilities, loadEnv } from "@polaris/config";
import * as signed from "./notifications/outbound-hooks";
import { bodyFor, sendWebhook, type WebhookPayload } from "./notifications/webhook-sender";
import { networkModeOf } from "@/lib/deploy/service-networks";
import { storedOutgoing } from "@/lib/deploy/outgoing-schema";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import {
    defaultProjectFlags,
    detectWebhookFormat,
    maskWebhookUrl,
    parseProjectFlags,
    effectiveStage,
    type EnvironmentStage,
    projectRoleFor,
    parseEnvironmentScope,
    parseTags,
    parseProjectCapabilities,
    resolveProjectCapabilities,
    ALL_PROJECT_CAPABILITIES,
    PROJECT_PRINCIPAL_LABELS,
    TOKEN_LIFETIME_DAYS,
    type EnvironmentNetworkMode,
    type ProjectAccessInput,
    type ProjectCapability,
    type ProjectFlags,
    type ProjectPrincipalKind,
    type ProjectRole,
    type ProjectTokenInput,
    type ProjectVisibility,
    type ProjectWebhookInput,
    type WebhookFormat
} from "@polaris/core";
import { readerWords } from "@/lib/i18n/reader-words";
import { LISTED_SCAN_LIMIT, listEntryKey } from "@/lib/list-entry";

// ---------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------

export interface ProjectEnvironmentView {
    id: string;
    name: string;
    slug: string;
    isDefault: boolean;
    serviceCount: number;
    createdAt: string;
    /** The branch its repository-built services follow, when it names one. */
    branch: string | null;
    /** The pull request it previews, when it is a preview. */
    pullRequest: number | null;
    /** "owner/repo" that pull request is on. */
    previewRepo: string | null;
    /** The pull request's own page, when its server is known. */
    previewUrl: string | null;
    /** How its services see each other: "shared", "environment" or "links". */
    networkMode: EnvironmentNetworkMode;
    /** The addresses its services may connect to, once it limits them. */
    outgoingHosts: string[];
    /** How many links its canvas holds - in "links" mode, the connections made. */
    linkCount: number;
    /** What it is for; an unmarked default environment reads as production. */
    stage: EnvironmentStage | null;
}

export interface ProjectSettingsView {
    id: string;
    name: string;
    slug: string;
    description: string;
    visibility: ProjectVisibility;
    flags: ProjectFlags;
    ownerId: string;
    ownerName: string;
    createdAt: string;
    environments: ProjectEnvironmentView[];
    serviceCount: number;
    /** Normalized labels; the projects list filters on them. */
    tags: string[];
    /** Whether this machine's daemon makes private networks. An older one keeps
     *  every service here on the shared network until Polaris is updated. */
    privateNetworksHere: boolean;
}

export async function getProjectSettings(projectId: string): Promise<ProjectSettingsView> {
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        include: {
            owner: { select: { name: true } },
            environments: {
                orderBy: { createdAt: "asc" },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    isDefault: true,
                    createdAt: true,
                    branch: true,
                    pullRequest: true,
                    previewRepo: true,
                    networkMode: true,
                    outgoingHosts: true,
                    layout: true,
                    stage: true,
                    _count: {
                        select: {
                            applications: { where: { binnedAt: null } },
                            databases: { where: { binnedAt: null } }
                        }
                    }
                }
            }
        }
    });
    if (!project) throw new Error("Project not found");
    const pullUrl = await pullUrls(
        project.ownerId,
        project.environments.flatMap((environment) => environment.previewRepo ?? [])
    );
    const environments = project.environments.map((environment) => ({
        id: environment.id,
        name: environment.name,
        slug: environment.slug,
        isDefault: environment.isDefault,
        serviceCount: environment._count.applications + environment._count.databases,
        createdAt: environment.createdAt.toISOString(),
        branch: environment.branch,
        pullRequest: environment.pullRequest,
        previewRepo: environment.previewRepo,
        previewUrl:
            environment.previewRepo && environment.pullRequest !== null
                ? pullUrl(environment.previewRepo, environment.pullRequest)
                : null,
        networkMode: networkModeOf(environment.networkMode),
        outgoingHosts: storedOutgoing(environment.outgoingHosts),
        linkCount: linksOfLayout(environment.layout).length,
        stage: effectiveStage(environment)
    }));
    return {
        id: project.id,
        name: project.name,
        slug: project.slug,
        description: project.description ?? "",
        tags: parseTags(project.tags),
        visibility: project.visibility as ProjectVisibility,
        flags: parseProjectFlags(project.flags),
        ownerId: project.ownerId,
        ownerName: project.owner.name,
        createdAt: project.createdAt.toISOString(),
        environments,
        serviceCount: environments.reduce(
            (total, environment) => total + environment.serviceCount,
            0
        ),
        privateNetworksHere: getCapabilities().privateNetworks
    };
}

/**
 * Rename a project and reword its description.
 *
 * The slug follows the name, because it is what a container is named after and
 * a project called something else with the old slug baked into every service is
 * a worse outcome than one rename. A collision keeps the old slug rather than
 * refusing the rename: the name is what the operator asked to change.
 */
export async function updateProjectGeneral(input: {
    projectId: string;
    ownerId: string;
    name: string;
    description: string;
}): Promise<void> {
    const desired = slugify(input.name);
    if (!desired) throw new Error("The name must contain letters or digits");
    const taken = await prisma.project.findFirst({
        where: { ownerId: input.ownerId, slug: desired, id: { not: input.projectId } },
        select: { id: true }
    });
    await prisma.project.update({
        where: { id: input.projectId },
        data: {
            name: input.name,
            slug: taken ? undefined : desired,
            description: input.description.trim() || null
        }
    });
}

export async function setProjectVisibility(
    projectId: string,
    visibility: ProjectVisibility
): Promise<void> {
    await prisma.project.update({ where: { id: projectId }, data: { visibility } });
}

export async function setProjectFlags(projectId: string, flags: ProjectFlags): Promise<void> {
    await prisma.project.update({
        where: { id: projectId },
        data: { flags: JSON.stringify(flags) }
    });
}

/** A project's flags, defaulted, for the code paths that act on them. */
export async function getProjectFlags(projectId: string): Promise<ProjectFlags> {
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { flags: true }
    });
    return project ? parseProjectFlags(project.flags) : defaultProjectFlags();
}

/** The same, reached from an environment - which is what a service knows about. */
export async function getFlagsForEnvironment(environmentId: string): Promise<ProjectFlags> {
    const environment = await prisma.environment.findUnique({
        where: { id: environmentId },
        select: { project: { select: { flags: true } } }
    });
    return parseProjectFlags(environment?.project.flags);
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export interface ProjectMemberView {
    id: string;
    principal: ProjectPrincipalKind;
    /** The account, team or organization. Null on the everyone entry. */
    principalId: string | null;
    /** Who this is for, in the words the screen shows. */
    name: string;
    /** A person's address if they show it to whoever is looking, their handle
     *  otherwise - a project's member list is other people's screen. Empty for a
     *  team, an organization, or everyone. */
    contact: string;
    /** The role the capabilities were taken from, or "custom" when they were not. */
    role: ProjectRole | "custom";
    capabilities: ProjectCapability[];
    /** The environments this reaches, or null for every one. */
    environmentIds: string[] | null;
    expiresAt: string | null;
    /** True once it has lapsed. The row stays on the list, marked, because
     *  somebody wondering why a colleague lost access is owed the reason. */
    expired: boolean;
    createdAt: string;
    /** True for the synthetic row standing in for the project's owner. */
    isOwner: boolean;
}

/** Which principal an entry names, from the one column of the three that is set. */
function principalOf(row: {
    userId: string | null;
    teamId: string | null;
    orgId: string | null;
}): ProjectPrincipalKind {
    if (row.userId) return "user";
    if (row.teamId) return "team";
    return row.orgId ? "org" : "everyone";
}

/**
 * Everyone with access to the project, owner first. The owner is not an entry,
 * but a list that does not show who owns the thing is a list that reads as if
 * nobody does - so they are rendered in, marked, and not removable.
 */
export async function listProjectMembers(
    projectId: string,
    viewer: { id: string; isAdmin: boolean }
): Promise<ProjectMemberView[]> {
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: {
            ownerId: true,
            createdAt: true,
            owner: { select: { id: true, name: true, email: true, username: true } },
            members: {
                orderBy: { createdAt: "asc" },
                include: {
                    user: { select: { id: true, name: true, email: true, username: true } },
                    team: { select: { id: true, name: true } },
                    org: { select: { id: true, name: true } }
                }
            }
        }
    });
    if (!project) throw new Error("Project not found");
    const people = project.members.map((member) => member.user).filter((user) => user !== null);
    const contacts = await contactLines(viewer, [project.owner, ...people]);
    const now = Date.now();
    return [
        {
            id: `owner:${project.ownerId}`,
            principal: "user",
            principalId: project.ownerId,
            name: project.owner.name,
            contact: contacts.get(project.ownerId) ?? "",
            role: "admin",
            capabilities: [...ALL_PROJECT_CAPABILITIES],
            environmentIds: null,
            expiresAt: null,
            expired: false,
            createdAt: project.createdAt.toISOString(),
            isOwner: true
        },
        ...project.members.map((member) => ({
            id: member.id,
            principal: principalOf(member),
            principalId: member.userId ?? member.teamId ?? member.orgId,
            name:
                member.user?.name ??
                (member.team ? `${member.team.name} (team)` : null) ??
                (member.org ? `${member.org.name} (organization)` : null) ??
                PROJECT_PRINCIPAL_LABELS.everyone,
            contact: member.userId ? (contacts.get(member.userId) ?? "") : "",
            role: (projectRoleFor(parseProjectCapabilities(member.capabilities)) ?? "custom") as
                ProjectRole | "custom",
            capabilities: parseProjectCapabilities(member.capabilities),
            environmentIds: parseEnvironmentScope(member.environments),
            expiresAt: member.expiresAt?.toISOString() ?? null,
            expired: member.expiresAt !== null && member.expiresAt.getTime() <= now,
            createdAt: member.createdAt.toISOString(),
            isOwner: false
        }))
    ];
}

/**
 * Where an entry's `where` clause points, per principal. Only one of the three
 * columns is ever set, which is what makes the unique index per principal work.
 *
 * A team or an organization is resolved against the ones the granter is on, the
 * same rosters the picker offers - an id that arrives without one being open on
 * screen names a group they cannot see the members of, and handing a project to
 * a roster you cannot read is not a grant anybody meant to make.
 */
async function resolvePrincipal(
    projectId: string,
    input: ProjectAccessInput,
    granterId: string
): Promise<{ userId: string | null; teamId: string | null; orgId: string | null }> {
    // A roster the granter reads: a restricted member is on it without seeing it.
    const onRoster = readsOrgWhere(granterId);
    if (input.principal === "everyone") return { userId: null, teamId: null, orgId: null };
    if (input.principal === "team") {
        if (!input.principalId) throw new Error("Pick a team");
        const team = await prisma.team.findFirst({
            where: { id: input.principalId, org: onRoster },
            select: { id: true }
        });
        if (!team) throw new Error("Pick one of the teams you are on");
        return { userId: null, teamId: team.id, orgId: null };
    }
    if (input.principal === "org") {
        if (!input.principalId) throw new Error("Pick an organization");
        const org = await prisma.organization.findFirst({
            where: { id: input.principalId, ...onRoster },
            select: { id: true }
        });
        if (!org) throw new Error("Pick one of the organizations you are in");
        return { userId: null, teamId: null, orgId: org.id };
    }

    // A person, by id when a picker supplied one and by what was typed otherwise -
    // an email or a username, because that is what whoever is adding them has in
    // front of them.
    const identifier = input.identifier?.trim() ?? "";
    const user = input.principalId
        ? await prisma.user.findUnique({ where: { id: input.principalId }, select: { id: true } })
        : // Under the same rule as every people search, so this field cannot be
          // used to ask whether an address has an account here.
          await resolveNamedAccount({ id: granterId }, identifier);
    if (!user) throw new Error("No account here matches that email or username");
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { ownerId: true }
    });
    if (!project) throw new Error("Project not found");
    if (project.ownerId === user.id) throw new Error("That account already owns this project");
    return { userId: user.id, teamId: null, orgId: null };
}

/** Whoever is writing an entry, and what they hold on the project themselves.
 *  Resolved by the caller through deploy-project-access, exactly as `ownerId` is. */
export interface ProjectAccessGranter {
    readonly id: string;
    readonly capabilities: readonly ProjectCapability[];
    /** The environments they reach, or null for every one. */
    readonly environmentIds: readonly string[] | null;
}

/**
 * Write one access entry, replacing whatever that principal already held.
 *
 * Replaced rather than stacked, the way every other grant in Polaris treats a
 * repeated one: two rows for the same person would be two answers to a question
 * that has one, and the narrower of them would look like it was in force.
 *
 * The capabilities are stored expanded and in full rather than as a role name, so
 * an entry keeps meaning what it meant on the day it was written even if the role
 * it was picked from changes later.
 *
 * An entry never reaches further than the person writing it: managing access is a
 * capability like any other, so an entry written to administer the roster while
 * staying out of the variables would otherwise be one click away from granting
 * itself the variables. The ceiling is checked here, where the stored set is
 * assembled, rather than at the call site - there is no second way to write a row.
 */
export async function setProjectAccess(
    input: ProjectAccessInput & { granter: ProjectAccessGranter }
): Promise<void> {
    const principal = await resolvePrincipal(input.projectId, input, input.granter.id);
    const capabilities = resolveProjectCapabilities(input);
    if (capabilities.length === 0) throw new Error("Choose at least one thing they may do");
    const held = new Set(input.granter.capabilities);
    if (capabilities.some((capability) => !held.has(capability))) {
        throw new Error("You can only give away what you can do on this project yourself");
    }

    // Only environments of this project, so a typed id cannot name one somewhere
    // else and quietly widen nothing while looking like it narrowed something.
    const environmentIds =
        input.environmentIds.length > 0
            ? (
                  await prisma.environment.findMany({
                      where: { projectId: input.projectId, id: { in: input.environmentIds } },
                      select: { id: true }
                  })
              ).map((environment) => environment.id)
            : [];
    if (input.environmentIds.length > 0 && environmentIds.length === 0) {
        throw new Error("Pick at least one environment in this project");
    }
    // The same ceiling for where the entry reaches: an empty list means every
    // environment, which somebody limited to one of them cannot hand out.
    const reaches = input.granter.environmentIds;
    if (
        reaches !== null &&
        (environmentIds.length === 0 || environmentIds.some((id) => !reaches.includes(id)))
    ) {
        throw new Error("You can only give access to the environments you reach yourself");
    }

    const data = {
        capabilities: JSON.stringify(capabilities),
        environments: environmentIds.length > 0 ? JSON.stringify(environmentIds) : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        role: projectRoleFor(capabilities) ?? "custom"
    };

    // The everyone entry has no id to key on - all three principal columns are
    // null, and nulls do not collide in a unique index - so it is found first.
    const existing = await prisma.projectMember.findFirst({
        where: { projectId: input.projectId, ...principal },
        select: { id: true }
    });
    if (existing) {
        await prisma.projectMember.update({ where: { id: existing.id }, data });
        return;
    }
    await prisma.projectMember.create({
        data: { projectId: input.projectId, ...principal, ...data, invitedBy: input.granter.id }
    });
}

export async function removeProjectMember(projectId: string, memberId: string): Promise<void> {
    await prisma.projectMember.deleteMany({ where: { id: memberId, projectId } });
}

/** The teams and organizations an account can hand a project to: the ones it is
 *  actually on, so the picker never offers a roster the person cannot see. */
export interface ProjectAccessCandidates {
    orgs: { id: string; name: string }[];
    teams: { id: string; name: string; orgName: string }[];
}

export async function listProjectAccessCandidates(
    userId: string
): Promise<ProjectAccessCandidates> {
    const orgs = await prisma.organization.findMany({
        where: readsOrgWhere(userId),
        orderBy: { name: "asc" },
        select: {
            id: true,
            name: true,
            teams: { orderBy: { name: "asc" }, select: { id: true, name: true } }
        }
    });
    return {
        orgs: orgs.map((org) => ({ id: org.id, name: org.name })),
        teams: orgs.flatMap((org) => org.teams.map((team) => ({ ...team, orgName: org.name })))
    };
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export interface ProjectTokenView {
    id: string;
    name: string;
    prefix: string;
    scopes: string[];
    /** Whose access the token acts with: the person who made it. */
    madeBy: string;
    expiresAt: string | null;
    lastUsedAt: string | null;
    revokedAt: string | null;
    /** Switched off by whoever made it: refused like a revoked one until on. */
    enabled: boolean;
    createdAt: string;
}

export async function listProjectTokens(projectId: string): Promise<ProjectTokenView[]> {
    const rows = await prisma.apiKey.findMany({
        where: { projectId, ciRuleId: null },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            name: true,
            prefix: true,
            scopes: true,
            expiresAt: true,
            lastUsedAt: true,
            revokedAt: true,
            enabled: true,
            createdAt: true,
            user: { select: { name: true } }
        }
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        scopes: safeList(row.scopes),
        madeBy: row.user.name,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        revokedAt: row.revokedAt?.toISOString() ?? null,
        enabled: row.enabled,
        createdAt: row.createdAt.toISOString()
    }));
}

function safeList(raw: string): string[] {
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is string => typeof entry === "string")
            : [];
    } catch {
        return [];
    }
}

/**
 * Mint a token that may only act on this project. It is issued against the
 * account of whoever minted it, so every call it makes is authorized against
 * what that person holds on the project at the time - their capabilities and
 * their environments - and never against the owner's. It is further narrowed to
 * `deploy.read`, or `deploy.manage` when a token that can change things was
 * asked for.
 *
 * The secret is returned once. There is no second chance to read it, which is
 * the point.
 */
export async function createProjectToken(
    input: ProjectTokenInput & { minterId: string }
): Promise<{ secret: string; prefix: string }> {
    const days = TOKEN_LIFETIME_DAYS[input.lifetime];
    const key = await createApiKey(input.minterId, {
        name: input.name,
        // Said in the minter's language: they are the one who reads the key list.
        description: (await readerWords("api"))("words.mintedToken"),
        // A deploy token is wired into something that runs on its own, which is
        // what "production" means on the key list whatever it is deploying to.
        environment: "production",
        scopes: input.canManage ? ["deploy.read", "deploy.manage"] : ["deploy.read"],
        allowedCidrs: [],
        allowedCountries: [],
        allowedContinents: [],
        // Unrestricted on both counts: a deploy token is presented by whatever CI
        // runs the deploy, from wherever it happens to run, and neither is known
        // when the token is minted.
        allowedUserAgents: [],
        deniedUserAgents: [],
        groupIds: [],
        expiresInDays: days ?? 0
    });
    await prisma.apiKey.update({ where: { id: key.id }, data: { projectId: input.projectId } });
    return { secret: key.secret, prefix: key.prefix };
}

/** Stop a token working, keeping the row so the trail of what it did survives. */
export async function revokeProjectToken(projectId: string, tokenId: string): Promise<void> {
    await prisma.apiKey.updateMany({
        where: { id: tokenId, projectId, revokedAt: null },
        data: { revokedAt: new Date() }
    });
}

export async function deleteProjectToken(projectId: string, tokenId: string): Promise<void> {
    await prisma.apiKey.deleteMany({ where: { id: tokenId, projectId } });
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export interface ProjectWebhookView {
    id: string;
    name: string;
    format: WebhookFormat;
    targetHint: string;
    events: string[];
    enabled: boolean;
    status: string;
    lastError: string | null;
    lastUsedAt: string | null;
    createdAt: string;
    /** Signed, retried and logged: every raw JSON endpoint. */
    signed: boolean;
    /** Turned off by Polaris after too many failed deliveries in a row. */
    switchedOff: boolean;
}

/** The format a program reads: sent signed, retried and kept in a log. */
const SIGNED_FORMAT: WebhookFormat = "generic";

const WEBHOOK_FIELDS = {
    id: true,
    name: true,
    format: true,
    targetHint: true,
    events: true,
    enabled: true,
    status: true,
    lastError: true,
    lastUsedAt: true,
    createdAt: true
} as const;

function toWebhookView(row: {
    id: string;
    name: string;
    format: string;
    targetHint: string;
    events: string;
    enabled: boolean;
    status: string;
    lastError: string | null;
    lastUsedAt: Date | null;
    createdAt: Date;
}): ProjectWebhookView {
    return {
        id: row.id,
        name: row.name,
        format: row.format as WebhookFormat,
        targetHint: row.targetHint,
        events: safeList(row.events),
        enabled: row.enabled,
        status: row.status,
        lastError: row.lastError,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        signed: row.format === SIGNED_FORMAT,
        switchedOff: false
    };
}

export async function listProjectWebhooks(projectId: string): Promise<ProjectWebhookView[]> {
    const rows = await prisma.projectWebhook.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        select: WEBHOOK_FIELDS
    });
    if (!rows.some((row) => row.format === SIGNED_FORMAT)) return rows.map(toWebhookView);
    // A retry settles after the row was written, so what the log says wins.
    const states = await signed.subjectHookStates(signed.projectSubject(projectId));
    return rows.map((row) => {
        const view = toWebhookView(row);
        const state = states.get(row.id);
        if (!state) return view;
        return {
            ...view,
            enabled: row.enabled && state.enabled,
            switchedOff: state.switchedOff,
            ...(state.last && {
                status: state.last.status === "sent" ? "ok" : "error",
                lastError: failureOf(state.last),
                lastUsedAt: state.last.createdAt
            })
        };
    });
}

/** A signed delivery's outcome in the sentences this list stores, null when it went. */
function failureOf(
    delivery: Pick<signed.OutboundDeliveryView, "status" | "error" | "responseStatus">
): string | null {
    if (delivery.status === "sent" || !delivery.error) return null;
    // i18n-ignore read in the reader's words through delivery-words
    return delivery.responseStatus
        ? `The endpoint answered HTTP ${delivery.responseStatus}.`
        : "The endpoint could not be reached.";
}

/**
 * The name of the project's webhook that already posts to this URL, or null. The
 * URL is the credential and is stored encrypted, so the page never holds it and the
 * repeat is caught here; only this project's webhooks are read and decrypted.
 */
export async function projectWebhookWithUrl(
    projectId: string,
    url: string
): Promise<{ id: string; name: string } | null> {
    const wanted = listEntryKey(url);
    const rows = await prisma.projectWebhook.findMany({
        where: { projectId },
        orderBy: { createdAt: "desc" },
        take: LISTED_SCAN_LIMIT,
        select: { id: true, name: true, encryptedUrl: true, urlNonce: true, urlKeyId: true }
    });
    const key = loadEnv().POLARIS_MASTER_KEY;
    for (const row of rows) {
        try {
            const stored = decryptSecret(
                {
                    ciphertext: Buffer.from(row.encryptedUrl),
                    nonce: Buffer.from(row.urlNonce),
                    keyId: row.urlKeyId ?? ""
                },
                key
            );
            if (listEntryKey(stored) === wanted) return { id: row.id, name: row.name };
        } catch {
            continue;
        }
    }
    return null;
}

export async function createProjectWebhook(
    input: ProjectWebhookInput
): Promise<{ hook: ProjectWebhookView; secret: string | null }> {
    // Discord and Slack want their own JSON; guessing from the URL means the
    // common case needs no choice at all, and an explicit pick still wins.
    const format = input.format ?? detectWebhookFormat(input.url);
    const blob = encryptSecret(input.url, loadEnv().POLARIS_MASTER_KEY);
    const row = await prisma.projectWebhook.create({
        data: {
            projectId: input.projectId,
            name: input.name,
            format,
            targetHint: maskWebhookUrl(input.url),
            encryptedUrl: blob.ciphertext,
            urlNonce: blob.nonce,
            urlKeyId: blob.keyId,
            events: JSON.stringify(input.events)
        },
        select: WEBHOOK_FIELDS
    });
    const secret =
        format === SIGNED_FORMAT
            ? await signed.adoptSubjectHook(signed.projectSubject(input.projectId), {
                  id: row.id,
                  name: row.name,
                  url: input.url,
                  enabled: true
              })
            : null;
    return { hook: toWebhookView(row), secret };
}

export async function setProjectWebhookEnabled(
    projectId: string,
    id: string,
    enabled: boolean
): Promise<void> {
    await prisma.projectWebhook.updateMany({ where: { id, projectId }, data: { enabled } });
    await signed.setSubjectHookEnabled(signed.projectSubject(projectId), id, enabled);
}

export async function deleteProjectWebhook(projectId: string, id: string): Promise<void> {
    await prisma.projectWebhook.deleteMany({ where: { id, projectId } });
    await signed.deleteSubjectHook(signed.projectSubject(projectId), id);
}

/**
 * A new signing secret, answered once. An endpoint added before Polaris signed
 * them gets its first one here.
 */
export async function rotateProjectWebhookSecret(
    projectId: string,
    id: string
): Promise<string | null> {
    const resolved = await webhookUrl(id);
    if (resolved?.projectId !== projectId || resolved.format !== SIGNED_FORMAT) return null;
    const subject = signed.projectSubject(projectId);
    return (
        (await signed.adoptSubjectHook(subject, { id, ...resolved })) ??
        (await signed.rotateSubjectHookSecret(subject, id))
    );
}

/** Sends one message to one endpoint: signed and logged when it is raw JSON. */
async function deliver(
    id: string,
    resolved: StoredWebhook,
    payload: WebhookPayload,
    options: { key?: string; once?: boolean } = {}
): Promise<{ error?: string; pending?: boolean }> {
    if (resolved.format !== SIGNED_FORMAT)
        return sendWebhook(resolved.url, resolved.format, payload);
    const subject = signed.projectSubject(resolved.projectId);
    // One added before they were signed gets its signed half on its first send.
    await signed.adoptSubjectHook(subject, { id, ...resolved });
    const body = bodyFor(resolved.format, payload);
    const sent = await signed.sendToSubjectHook(subject, id, payload.event, body, options);
    const error = sent && failureOf(sent);
    return error ? { error, pending: sent.status === "pending" } : {};
}

interface StoredWebhook {
    projectId: string;
    name: string;
    url: string;
    enabled: boolean;
    format: WebhookFormat;
}

/** The URL behind a webhook. Server-side only - it is the credential, and is
 *  never handed back to a client. */
async function webhookUrl(id: string): Promise<StoredWebhook | null> {
    const row = await prisma.projectWebhook.findUnique({ where: { id } });
    if (!row) return null;
    try {
        const url = decryptSecret(
            {
                ciphertext: Buffer.from(row.encryptedUrl),
                nonce: Buffer.from(row.urlNonce),
                keyId: row.urlKeyId ?? ""
            },
            loadEnv().POLARIS_MASTER_KEY
        );
        return {
            projectId: row.projectId,
            name: row.name,
            url,
            enabled: row.enabled,
            format: row.format as WebhookFormat
        };
    } catch {
        return null;
    }
}

async function recordWebhookResult(id: string, error: string | null): Promise<void> {
    await prisma.projectWebhook.updateMany({
        where: { id },
        data: { status: error ? "error" : "ok", lastError: error, lastUsedAt: new Date() }
    });
}

/** Send a sample event, so the operator finds out the endpoint is wrong now
 *  rather than during the deploy they needed to hear about. */
export async function testProjectWebhook(
    projectId: string,
    id: string
): Promise<{ error?: string }> {
    const owned = await prisma.projectWebhook.findFirst({
        where: { id, projectId },
        select: { id: true }
    });
    if (!owned) return { error: (await readerWords("api"))("refusals.deploy.webhookNotFound") };
    const resolved = await webhookUrl(id);
    if (!resolved)
        return { error: (await readerWords("api"))("refusals.deploy.webhookUrlUnreadable") };
    const t = await readerWords("notices");
    const result = await deliver(
        id,
        resolved,
        {
            event: "test",
            level: "info",
            title: t("deployTest.title"),
            body: t("deployTest.body"),
            url: null,
            at: new Date().toISOString()
        },
        { once: true }
    );
    await recordWebhookResult(id, result.error ?? null);
    return result.error ? { error: result.error } : {};
}

/**
 * Post one message to one project webhook, whatever events it subscribed to:
 * the sender named this endpoint itself (an automation's notify step), so the
 * deploy-event filter does not apply. Records the result on the row like any
 * other send. Null when it went; otherwise a short reason code.
 */
export async function sendToProjectWebhook(
    id: string,
    message: { event: string; title: string; body: string | null; url: string | null }
): Promise<"gone" | "off" | "failed" | null> {
    const hook = await prisma.projectWebhook.findUnique({
        where: { id },
        select: { enabled: true }
    });
    if (!hook) return "gone";
    if (!hook.enabled) return "off";
    const resolved = await webhookUrl(id);
    if (!resolved) {
        await recordWebhookResult(id, "The stored URL could not be read.");
        return "gone";
    }
    const result = await deliver(id, resolved, {
        ...message,
        level: "info",
        at: new Date().toISOString()
    });
    await recordWebhookResult(id, result.error ?? null);
    // One still being retried is on its way, not lost.
    return result.error && !result.pending ? "failed" : null;
}

/**
 * Report a deploy to every endpoint on the project that asked for this event.
 * Never throws: it runs inside the deploy's own completion path, and a webhook
 * nobody maintains any more must not take a deploy's reporting down with it.
 */
export async function dispatchProjectWebhooks(input: {
    projectId: string;
    event: string;
    title: string;
    body: string | null;
    url: string | null;
    level: "info" | "success" | "warning" | "danger";
    /** What it is about, for an endpoint a program reads. */
    data?: Record<string, unknown>;
    /** The same thing reported twice with one key is sent once. */
    key?: string;
}): Promise<void> {
    try {
        const hooks = await prisma.projectWebhook.findMany({
            where: { projectId: input.projectId, enabled: true },
            select: { id: true, events: true }
        });
        if (hooks.length === 0) return;
        const at = new Date().toISOString();
        // Whole, as a chat app refuses a link without its address. Loaded here:
        // dispatch reaches the hooks above, so a static import is a cycle.
        const { absoluteHref } = await import("./notifications/dispatch");
        const url = await absoluteHref(input.url);
        for (const hook of hooks) {
            const wanted = safeList(hook.events);
            // No selection means every event, so a webhook added without a
            // choice still reports something.
            if (wanted.length > 0 && !wanted.includes(input.event)) continue;
            const resolved = await webhookUrl(hook.id);
            if (!resolved) {
                await recordWebhookResult(hook.id, "The stored URL could not be read.");
                continue;
            }
            const result = await deliver(
                hook.id,
                resolved,
                {
                    event: input.event,
                    level: input.level,
                    title: input.title,
                    body: input.body,
                    url,
                    at,
                    data: { projectId: input.projectId, ...input.data }
                },
                { key: input.key }
            );
            await recordWebhookResult(hook.id, result.error ?? null);
        }
    } catch (error) {
        console.error("polaris: could not deliver the project webhooks:", error);
    }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export interface ServiceUsage {
    id: string;
    name: string;
    kind: "application" | "database";
    environmentName: string;
    running: boolean;
    cpuPercent: number | null;
    memUsedBytes: number | null;
    /** Bytes across every volume attached to it, when any could be measured. */
    volumeBytes: number | null;
    volumeCount: number;
}

export interface ProjectUsage {
    services: ServiceUsage[];
    totals: {
        services: number;
        running: number;
        cpuPercent: number | null;
        memUsedBytes: number | null;
        volumeBytes: number | null;
        volumes: number;
    };
    /** When the newest sample behind these figures was taken. */
    sampledAt: string | null;
}

/**
 * What the project is consuming, from the most recent sample of each subject.
 * This reads the collected history rather than probing every container live: the
 * screen is a summary of the project, and making it a fan-out of Docker calls
 * would make opening it the most expensive thing in the app.
 */
export async function getProjectUsage(projectId: string): Promise<ProjectUsage> {
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        include: {
            environments: {
                orderBy: { createdAt: "asc" },
                include: {
                    applications: {
                        where: { binnedAt: null },
                        select: {
                            id: true,
                            name: true,
                            currentDeploymentId: true,
                            volumes: { select: { id: true } }
                        }
                    },
                    databases: {
                        where: { binnedAt: null },
                        select: { id: true, name: true, status: true }
                    }
                }
            }
        }
    });
    if (!project) throw new Error("Project not found");

    const appIds = project.environments.flatMap((environment) =>
        environment.applications.map((app) => app.id)
    );
    const volumeIds = project.environments.flatMap((environment) =>
        environment.applications.flatMap((app) => app.volumes.map((volume) => volume.id))
    );
    const [appSamples, volumeSamples] = await Promise.all([
        latestSamples("app", appIds),
        latestSamples("volume", volumeIds)
    ]);

    const services: ServiceUsage[] = [];
    let newest: Date | null = null;
    for (const sample of [...appSamples.values(), ...volumeSamples.values()]) {
        if (!newest || sample.ts > newest) newest = sample.ts;
    }

    for (const environment of project.environments) {
        for (const app of environment.applications) {
            const sample = appSamples.get(app.id);
            const bytes = app.volumes
                .map((volume) => volumeSamples.get(volume.id)?.diskUsedBytes)
                .filter((value): value is bigint => value != null);
            services.push({
                id: app.id,
                name: app.name,
                kind: "application",
                environmentName: environment.name,
                running: Boolean(app.currentDeploymentId),
                cpuPercent: sample?.cpuPercent ?? null,
                memUsedBytes: sample?.memUsedBytes != null ? Number(sample.memUsedBytes) : null,
                volumeBytes:
                    bytes.length > 0 ? bytes.reduce((sum, value) => sum + Number(value), 0) : null,
                volumeCount: app.volumes.length
            });
        }
        for (const database of environment.databases) {
            // A managed database is a container Polaris did not attach a Volume
            // row to, so it has no measurable volume of its own here - its state
            // is what the screen can honestly report.
            services.push({
                id: database.id,
                name: database.name,
                kind: "database",
                environmentName: environment.name,
                running: ["running", "active", "healthy", "ready"].includes(
                    database.status.toLowerCase()
                ),
                cpuPercent: null,
                memUsedBytes: null,
                volumeBytes: null,
                volumeCount: 0
            });
        }
    }

    const measured = services.filter(
        (service) => service.cpuPercent != null || service.memUsedBytes != null
    );
    return {
        services,
        totals: {
            services: services.length,
            running: services.filter((service) => service.running).length,
            cpuPercent:
                measured.length > 0
                    ? Math.round(
                          measured.reduce((sum, service) => sum + (service.cpuPercent ?? 0), 0) * 10
                      ) / 10
                    : null,
            memUsedBytes:
                measured.length > 0
                    ? measured.reduce((sum, service) => sum + (service.memUsedBytes ?? 0), 0)
                    : null,
            volumeBytes:
                volumeSamples.size > 0
                    ? [...volumeSamples.values()].reduce(
                          (sum, sample) => sum + Number(sample.diskUsedBytes ?? 0n),
                          0
                      )
                    : null,
            volumes: volumeIds.length
        },
        sampledAt: newest?.toISOString() ?? null
    };
}

/** The newest sample per subject, keyed by subject id. */
async function latestSamples(subjectType: string, ids: string[]) {
    const map = new Map<
        string,
        {
            ts: Date;
            cpuPercent: number | null;
            memUsedBytes: bigint | null;
            diskUsedBytes: bigint | null;
        }
    >();
    if (ids.length === 0) return map;
    // A window rather than the whole table: a sample older than this describes a
    // container that is no longer reporting, and showing it as current would be
    // worse than showing nothing.
    const since = new Date(Date.now() - 30 * 60 * 1000);
    const rows = await prisma.metricSample.findMany({
        where: { subjectType, subjectId: { in: ids }, ts: { gte: since } },
        orderBy: { ts: "asc" },
        select: {
            subjectId: true,
            ts: true,
            cpuPercent: true,
            memUsedBytes: true,
            diskUsedBytes: true
        }
    });
    for (const row of rows) {
        map.set(row.subjectId, {
            ts: row.ts,
            cpuPercent: row.cpuPercent,
            memUsedBytes: row.memUsedBytes,
            diskUsedBytes: row.diskUsedBytes
        });
    }
    return map;
}

// ---------------------------------------------------------------------------
// Template export
// ---------------------------------------------------------------------------

/**
 * The project written out as a portable description of itself: environments,
 * services, their sources and ports, volumes, and the *names* of the variables
 * each service needs.
 *
 * Values are deliberately absent. A template is a thing people pass around, and
 * a template that carries a database password is a leak with a share button on
 * it - so the reader gets the shape and fills in the secrets themselves.
 */
export async function exportProjectTemplate(projectId: string): Promise<Record<string, unknown>> {
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        include: {
            environments: {
                orderBy: { createdAt: "asc" },
                include: {
                    applications: {
                        where: { binnedAt: null },
                        orderBy: { createdAt: "asc" },
                        include: {
                            volumes: true,
                            domains: { select: { kind: true, targetPort: true } }
                        }
                    },
                    databases: { where: { binnedAt: null }, orderBy: { createdAt: "asc" } }
                }
            }
        }
    });
    if (!project) throw new Error("Project not found");

    const scopeIds = [
        ...project.environments.map((environment) => environment.id),
        ...project.environments.flatMap((environment) =>
            environment.applications.map((app) => app.id)
        )
    ];
    const variables = await prisma.envVar.findMany({
        where: { scopeId: { in: scopeIds } },
        select: { scopeType: true, scopeId: true, key: true, isSecret: true }
    });
    const keysFor = (scopeType: string, scopeId: string) =>
        variables
            .filter((entry) => entry.scopeType === scopeType && entry.scopeId === scopeId)
            .map((entry) => ({ key: entry.key, secret: entry.isSecret }));

    return {
        polarisTemplate: 1,
        name: project.name,
        description: project.description ?? "",
        exportedAt: new Date().toISOString(),
        environments: project.environments.map((environment) => ({
            name: environment.name,
            isDefault: environment.isDefault,
            variables: keysFor("environment", environment.id),
            services: environment.applications.map((app) => ({
                name: app.name,
                sourceType: app.sourceType,
                source: redactSource(app.sourceConfig),
                autoDeploy: app.autoDeploy,
                deployBranch: app.deployBranch,
                keepReleases: app.keepReleases,
                replicas: app.replicas,
                ports: [...new Set(app.domains.map((domain) => domain.targetPort))],
                variables: keysFor("application", app.id),
                volumes: app.volumes.map((volume) => ({
                    name: volume.name,
                    mountPath: volume.mountPath,
                    kind: volume.kind,
                    sizeLimit: volume.sizeLimit
                }))
            })),
            databases: environment.databases.map((database) => ({
                name: database.name,
                engine: database.engine,
                version: database.version
            }))
        }))
    };
}
