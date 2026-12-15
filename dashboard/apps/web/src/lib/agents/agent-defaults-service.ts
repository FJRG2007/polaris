/**
 * What repositories inherit, and from where.
 *
 * Four tiers answer the same questions, most specific first: one repository, one
 * GitHub account or organization, everything this person owns, and the whole
 * deployment. Anything none of them answers falls to the built-in defaults in
 * @polaris/core. The resolution itself is pure and lives there; this module is
 * the reads and writes behind it.
 *
 * Where each tier lives follows who owns the decision. The three a person makes
 * for their own repositories are rows of `AgentDefaults` keyed by their user id -
 * same shape, differing only in how widely they apply, so one table means one
 * write path and no chance of the two drifting apart. The deployment-wide tier
 * is not theirs to set: it is an administrator's, so it lives in the platform
 * `Setting` table and is written from /admin, the same split Display defaults
 * uses.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { getSetting, setSetting } from "@/lib/setting-store";
import {
    agentDefaultsSchema,
    resolveAgentPolicy,
    type AgentDefaultsInput,
    type AgentEffort,
    type AgentExecution,
    type AgentGateMode,
    type AgentPolicy,
    type AgentPolicyOverride,
    type AgentPushPolicy,
    type AgentShellPolicy
} from "@polaris/core";

/** This person's own catch-all tier. Not a login, so it can never collide with
 *  one. */
export const GENERAL_SCOPE = "";

/** Where the deployment-wide tier is stored. */
const PLATFORM_KEY = "agents.defaults";

/** One tier as the screens read and write it. Every field is nullable: null is
 *  "inherit", and the screen renders it as such. */
export interface AgentDefaultsView {
    scope: string;
    execution: AgentExecution | null;
    poolId: string | null;
    poolName: string | null;
    model: string | null;
    /** Models to try when the one above will not serve the run, most preferred
     *  first. Null is inherit; an empty list is a deliberate "nowhere". */
    fallback: string[] | null;
    effort: AgentEffort | null;
    push: AgentPushPolicy | null;
    shell: AgentShellPolicy | null;
    publicRepos: boolean | null;
    privateRepos: boolean | null;
    pullRequests: boolean | null;
    issues: boolean | null;
    gate: AgentGateMode | null;
    enigma: core.EnigmaSettings;
    /** Which pull requests are reviewed on their own at this tier. */
    review: core.ReviewSettings;
}

/** The GitHub account a repository belongs to, which is the scope key its
 *  organization tier is stored under. Lowercased, because GitHub logins are
 *  case-insensitive and two rows for one account would silently disagree. */
export function scopeOf(repoFullName: string): string {
    return (repoFullName.split("/")[0] ?? "").toLowerCase();
}

/** The most accounts a tier picker offers. */
const SCOPE_LIMIT = 500;

/**
 * The accounts a person has repositories in, as `scopeOf` names them -
 * worked out in the database, so the screen reads the distinct accounts
 * rather than every repository to find them.
 */
export async function repoScopes(ownerId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ scope: string }[]>`
        SELECT DISTINCT lower(split_part("repoFullName", '/', 1)) AS scope
        FROM "AgentRepo"
        WHERE "ownerId" = ${ownerId}::uuid
        ORDER BY scope
        LIMIT ${SCOPE_LIMIT}`;
    return rows.map((row) => row.scope).filter(Boolean);
}

const SELECT = {
    scope: true,
    execution: true,
    poolId: true,
    model: true,
    fallback: true,
    effort: true,
    push: true,
    shell: true,
    publicRepos: true,
    privateRepos: true,
    pullRequests: true,
    issues: true,
    gate: true,
    enigma: true,
    review: true,
    pool: { select: { name: true } }
} as const;

type Row = {
    scope: string;
    execution: string | null;
    poolId: string | null;
    model: string | null;
    fallback: string | null;
    effort: string | null;
    push: string | null;
    shell: string | null;
    publicRepos: boolean | null;
    privateRepos: boolean | null;
    pullRequests: boolean | null;
    issues: boolean | null;
    gate: string | null;
    enigma: string | null;
    review: string | null;
    pool: { name: string } | null;
};

function toView(row: Row): AgentDefaultsView {
    return {
        scope: row.scope,
        execution: row.execution as AgentExecution | null,
        poolId: row.poolId,
        poolName: row.pool?.name ?? null,
        model: row.model,
        fallback: parseFallback(row.fallback),
        effort: row.effort as AgentEffort | null,
        push: row.push as AgentPushPolicy | null,
        shell: row.shell as AgentShellPolicy | null,
        publicRepos: row.publicRepos,
        privateRepos: row.privateRepos,
        pullRequests: row.pullRequests,
        issues: row.issues,
        gate: row.gate as AgentGateMode | null,
        // Read through the parser rather than handed over raw: a column written by
        // a newer build can name a scope this one does not have.
        enigma: core.parseEnigmaSettings(row.enigma),
        review: core.parseReviewSettings(row.review)
    };
}

/** Every tier this owner has set, general first and organizations after it in
 *  name order - the order the settings screen lists them in. */
export async function listAgentDefaults(ownerId: string): Promise<AgentDefaultsView[]> {
    const rows = await prisma.agentDefaults.findMany({
        where: { ownerId },
        select: SELECT,
        orderBy: { scope: "asc" }
    });
    return rows.map(toView);
}

/** One tier, or null when nobody has set it. */
export async function getAgentDefaults(
    ownerId: string,
    scope: string
): Promise<AgentDefaultsView | null> {
    const row = await prisma.agentDefaults.findUnique({
        where: { ownerId_scope: { ownerId, scope } },
        select: SELECT
    });
    return row ? toView(row) : null;
}

/**
 * Store one tier.
 *
 * A tier whose every field is null is deleted rather than kept: an empty row and
 * no row mean the same thing to the resolver, and leaving it would show an
 * organization on the settings screen that decides nothing.
 */
export async function saveAgentDefaults(ownerId: string, input: AgentDefaultsInput): Promise<void> {
    const { scope, ...values } = input;
    // A review block of nothing but nulls decides nothing, same as no block.
    if (core.reviewSettingsEmpty(values.review)) values.review = null;
    const empty = Object.values(values).every((value) => value === null);
    if (empty) {
        await prisma.agentDefaults.deleteMany({ where: { ownerId, scope } });
        return;
    }
    // A pool only means anything for `runners`; storing one beside another
    // execution would leave the screen showing a machine nothing runs on.
    const poolId = values.execution === "runners" ? values.poolId : null;
    // The chain is a list everywhere except in the column, which is text - the
    // schema carries no scalar arrays, so every JSON value here is stored as a
    // string and read back through `parseFallback`.
    const data = {
        ...values,
        poolId,
        fallback: values.fallback === null ? null : JSON.stringify(values.fallback),
        // Null clears the tier rather than storing an empty object, so "nothing
        // set here" and "everything set here to its default" stay different.
        enigma: values.enigma ? JSON.stringify(values.enigma) : null,
        review: values.review ? JSON.stringify(values.review) : null
    };
    await prisma.agentDefaults.upsert({
        where: { ownerId_scope: { ownerId, scope } },
        create: { ownerId, scope, ...data },
        update: data
    });
}

/**
 * A tier's Enigma settings with its older `gate` column folded in. `gate`
 * predates the settings column and is still its own field on a tier, so it
 * counts only where the settings say nothing about the gate.
 */
export function withTierGate(
    settings: core.EnigmaSettings,
    gate: string | null | undefined
): core.EnigmaSettings {
    return settings.gate === null && gate && core.isEnigmaGateMode(gate)
        ? { ...settings, gate }
        : settings;
}

/**
 * A person's own Enigma settings - their general tier, its `gate` column folded
 * in - what the instance's tier beneath it resolves to on its own, and what the
 * two resolve to together. One row and one setting read.
 */
export async function ownEnigma(ownerId: string): Promise<{
    own: core.EnigmaSettings;
    inherited: core.ResolvedEnigma;
    resolved: core.ResolvedEnigma;
}> {
    const [row, platform] = await Promise.all([
        prisma.agentDefaults.findUnique({
            where: { ownerId_scope: { ownerId, scope: GENERAL_SCOPE } },
            select: { enigma: true, gate: true }
        }),
        getPlatformAgentDefaults()
    ]);
    const own = withTierGate(core.parseEnigmaSettings(row?.enigma ?? null), row?.gate);
    const beneath = withTierGate(platform.enigma, platform.gate);
    return {
        own,
        inherited: core.resolveEnigma(beneath),
        resolved: core.resolveEnigma(own, beneath)
    };
}

/** Store a person's own Enigma settings, leaving the rest of their tier as it is. */
export async function saveOwnEnigma(ownerId: string, enigma: core.EnigmaSettings): Promise<void> {
    const value = JSON.stringify(enigma);
    await prisma.agentDefaults.upsert({
        where: { ownerId_scope: { ownerId, scope: GENERAL_SCOPE } },
        create: { ownerId, scope: GENERAL_SCOPE, enigma: value },
        update: { enigma: value }
    });
}

/**
 * A person's own review defaults - their general tier's `pullRequests` and
 * review settings - with the deployment's tier beneath them. What the Code
 * review page in Polar reads, and what a GitLab project, which has no account
 * tier, resolves against.
 */
export async function ownReviewDefaults(ownerId: string): Promise<{
    pullRequests: boolean | null;
    review: core.ReviewSettings;
    platform: AgentDefaultsView;
}> {
    const [row, platform] = await Promise.all([
        prisma.agentDefaults.findUnique({
            where: { ownerId_scope: { ownerId, scope: GENERAL_SCOPE } },
            select: { pullRequests: true, review: true }
        }),
        getPlatformAgentDefaults()
    ]);
    return {
        pullRequests: row?.pullRequests ?? null,
        review: core.parseReviewSettings(row?.review ?? null),
        platform
    };
}

/**
 * Store a person's own review defaults, leaving every other field of their
 * general tier as it is. A review block of nothing but nulls is stored as
 * nothing, the same as `saveAgentDefaults` does.
 */
export async function saveOwnReviewDefaults(
    ownerId: string,
    values: { pullRequests: boolean | null; review: core.ReviewSettings }
): Promise<void> {
    const review = core.reviewSettingsEmpty(values.review) ? null : JSON.stringify(values.review);
    await prisma.agentDefaults.upsert({
        where: { ownerId_scope: { ownerId, scope: GENERAL_SCOPE } },
        create: { ownerId, scope: GENERAL_SCOPE, pullRequests: values.pullRequests, review },
        update: { pullRequests: values.pullRequests, review }
    });
}

export async function removeAgentDefaults(ownerId: string, scope: string): Promise<void> {
    await prisma.agentDefaults.deleteMany({ where: { ownerId, scope } });
}

/**
 * The deployment-wide tier, under everything anybody sets for themselves.
 *
 * Stored as one JSON value rather than a row, because it has no owner to key a
 * row on and because that is what every other platform default here does. A
 * value written by a newer Polaris, or by hand, is read through the same schema
 * as the form - anything it does not understand becomes "inherit" rather than a
 * setting nobody can see or correct.
 */
export async function getPlatformAgentDefaults(): Promise<AgentDefaultsView> {
    const stored = await getSetting(PLATFORM_KEY);
    let parsed: unknown = {};
    try {
        parsed = stored ? JSON.parse(stored) : {};
    } catch {
        parsed = {};
    }
    const result = agentDefaultsSchema.safeParse(parsed);
    const values = result.success ? result.data : agentDefaultsSchema.parse({});
    return {
        ...values,
        scope: GENERAL_SCOPE,
        poolName: null,
        enigma: values.enigma ?? core.INHERIT_ENIGMA,
        review: values.review ?? core.INHERIT_REVIEW
    };
}

/** Store it, or forget the key when it decides nothing. */
export async function savePlatformAgentDefaults(input: AgentDefaultsInput): Promise<void> {
    const { scope: _scope, ...values } = input;
    if (core.reviewSettingsEmpty(values.review)) values.review = null;
    const empty = Object.values(values).every((value) => value === null);
    if (empty) {
        await setSetting(PLATFORM_KEY, null);
        return;
    }
    // A pool only means anything for `runners`, same as the per-person tiers.
    const poolId = values.execution === "runners" ? values.poolId : null;
    await setSetting(PLATFORM_KEY, JSON.stringify({ ...values, poolId }));
}

/** What a tier contributes to the policy, with the columns that are not part of
 *  it left out. */
function overrideOf(
    row: AgentDefaultsView | AgentPolicyOverride | null
): AgentPolicyOverride | null {
    if (!row) return null;
    const value = row as AgentDefaultsView;
    return {
        publicRepos: value.publicRepos ?? null,
        privateRepos: value.privateRepos ?? null,
        pullRequests: value.pullRequests ?? null,
        issues: value.issues ?? null,
        gate: (value.gate as AgentPolicy["gate"] | null) ?? null
    };
}

/** What a repository row itself decides. Its own columns win over both tiers. */
export interface RepoPolicyColumns {
    repoFullName: string;
    pullRequests: boolean | null;
    issues: boolean | null;
    gate: string | null;
}

/**
 * The policy in force for one repository, over all four tiers.
 *
 * The two owned tiers are read in one query rather than two: they are rows of
 * the same table and the webhook path asks for this on every event it might act
 * on.
 */
export async function policyForRepo(
    ownerId: string,
    repo: RepoPolicyColumns
): Promise<AgentPolicy> {
    const scope = scopeOf(repo.repoFullName);
    const [rows, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId, scope: { in: [scope, GENERAL_SCOPE] } },
            select: SELECT
        }),
        getPlatformAgentDefaults()
    ]);
    const org = rows.find((row) => row.scope === scope) ?? null;
    const general = rows.find((row) => row.scope === GENERAL_SCOPE) ?? null;
    return resolveAgentPolicy(
        {
            pullRequests: repo.pullRequests,
            issues: repo.issues,
            gate: (repo.gate as AgentPolicy["gate"] | null) ?? null
        },
        overrideOf(org ? toView(org) : null),
        overrideOf(general ? toView(general) : null),
        overrideOf(platform)
    );
}

/**
 * The review settings saved for one repository, over all four tiers, nearest
 * first. The repository's own file, when a tier points at it, is laid over this
 * by the caller - it needs GitHub, and this needs only the database.
 */
export async function savedReviewTiers(
    ownerId: string,
    repo: { repoFullName: string; review: string | null }
): Promise<core.ReviewSettings[]> {
    const scope = scopeOf(repo.repoFullName);
    const [rows, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId, scope: { in: [scope, GENERAL_SCOPE] } },
            select: { scope: true, review: true }
        }),
        getPlatformAgentDefaults()
    ]);
    const tier = (name: string) =>
        core.parseReviewSettings(rows.find((row) => row.scope === name)?.review ?? null);
    return [
        core.parseReviewSettings(repo.review),
        tier(scope),
        tier(GENERAL_SCOPE),
        platform.review
    ];
}

/**
 * The policy a repository nobody has configured yet would get.
 *
 * Used by the add dialog, which has to know whether the visibility it is looking
 * at is allowed before it offers to enable anything.
 */
export async function policyForNewRepo(
    ownerId: string,
    repoFullName: string
): Promise<AgentPolicy> {
    return policyForRepo(ownerId, { repoFullName, pullRequests: null, issues: null, gate: null });
}

/**
 * The configuration a new repository starts from, tier by tier.
 *
 * Only the fields a tier actually answered are returned; the caller falls back
 * to the recommendation for the execution and to the visibility-derived shell,
 * both of which depend on the repository rather than on a tier.
 */
export async function inheritedConfig(
    ownerId: string,
    repoFullName: string
): Promise<
    Pick<AgentDefaultsView, "execution" | "poolId" | "model" | "effort" | "push" | "shell">
> {
    const scope = scopeOf(repoFullName);
    const [rows, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId, scope: { in: [scope, GENERAL_SCOPE] } },
            select: SELECT
        }),
        getPlatformAgentDefaults()
    ]);
    const org = rows.find((row) => row.scope === scope);
    const general = rows.find((row) => row.scope === GENERAL_SCOPE);
    const pick = <K extends "execution" | "poolId" | "model" | "effort" | "push" | "shell">(
        key: K
    ) => (org?.[key] ?? general?.[key] ?? platform[key] ?? null) as AgentDefaultsView[K];
    return {
        execution: pick("execution"),
        poolId: pick("poolId"),
        model: pick("model"),
        effort: pick("effort"),
        push: pick("push"),
        shell: pick("shell")
    };
}

/**
 * The fallback lists the three tiers hold, most specific first.
 *
 * Returned as tiers rather than already resolved because the resolution rule
 * lives in @polaris/core with every other one, and because "this tier said
 * nothing" and "this tier said nowhere" are different answers that a merged
 * result could not tell apart.
 */
export async function inheritedFallback(
    ownerId: string,
    repoFullName: string
): Promise<Array<string[] | null>> {
    const scope = scopeOf(repoFullName);
    const [rows, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId, scope: { in: [scope, GENERAL_SCOPE] } },
            select: { scope: true, fallback: true }
        }),
        getPlatformAgentDefaults()
    ]);
    return [
        parseFallback(rows.find((row) => row.scope === scope)?.fallback),
        parseFallback(rows.find((row) => row.scope === GENERAL_SCOPE)?.fallback),
        platform.fallback
    ];
}

/** A stored list, or null for a tier that never set one. A row that will not
 *  parse is read as "said nothing" rather than as an empty list: guessing the
 *  second would silently turn a configured chain off. */
export function parseFallback(value: string | null | undefined): string[] | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is string => typeof entry === "string")
            : null;
    } catch {
        return null;
    }
}
