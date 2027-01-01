/**
 * The gateway's own credentials and what they are held to.
 *
 * - A client profile is a person's set of rules for a client: a system prompt
 *   put first on every call (the client's own system text still follows it,
 *   but cannot take its place), a model every call runs on, and monthly
 *   ceilings of tokens and requests.
 * - A gateway key is an ordinary Polaris API key scoped to `polar.use`, made
 *   from Polar's screen, with a row that binds it to a profile. Revoking it is
 *   revoking the key; the row goes with the key.
 * - A URL token (`/api/v1/t/<token>/...`) is for a client that can only be
 *   given an address. It is `plt_<prefix>.<secret>`: the prefix finds the
 *   row, only the SHA-256 of the whole is stored, and the comparison is
 *   constant-time (`tokenMatchesHash`), as API keys are.
 *
 * A key, token or profile made on an organization's shelf carries that
 * organization (`orgId`); null is the person's own, which is everything made
 * before organizations had a Polar scope. The organization is the scope the
 * credential acts for (`lib/polar/scope.ts`), and a credential made for one is
 * refused once its maker is no longer on the roster (`stillOnRoster`).
 *
 * Every query names its owner, and every list is bounded. Deleting a profile
 * revokes the keys and tokens bound to it first: a client that was held to a
 * prompt must not quietly lose it.
 *
 * Server-only.
 */

import { z } from "zod";
import { randomBytes } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { generateToken, hashToken, tokenMatchesHash } from "@polaris/core/tokens";
import { monthStart } from "@/lib/polar/usage";
import {
    APP_LOGO_MAX,
    appRulesSchema,
    readAppRules,
    type AppRules
} from "@/lib/polar/gateway/app-rules";

/** Most profiles, keys and tokens one person may hold. */
export const PROFILES_MOST = 50;
export const TOKENS_MOST = 100;
/** Longest system prompt a profile carries. */
export const PROFILE_PROMPT_MAX = 20_000;

/** The public half of a URL token. */
export const URL_TOKEN_PREFIX = "plt";
const TAIL_LENGTH = 4;

export const profileInputSchema = z.object({
    name: z.string().trim().min(1).max(60),
    systemPrompt: z.string().max(PROFILE_PROMPT_MAX).default(""),
    model: z
        .string()
        .trim()
        .max(300)
        .nullable()
        .default(null)
        .transform((value) => value || null),
    // What its column can hold.
    monthlyTokens: z.number().int().min(1).max(2_147_483_647).nullable().default(null),
    monthlyRequests: z.number().int().min(1).max(1e9).nullable().default(null),
    monthlyUsd: z.number().min(0.01).max(1e7).multipleOf(0.01).nullable().default(null),
    // Absent keeps the stored rules; null makes it a plain profile again.
    app: appRulesSchema.nullable().optional(),
    // Absent keeps the stored picture; "" takes it off.
    logo: z
        .string()
        .max(APP_LOGO_MAX)
        .regex(/^(data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+=*)?$/)
        .optional()
});
export type ProfileInput = z.infer<typeof profileInputSchema>;

/** A profile as a caller is held to it. */
export interface GatewayProfile {
    id: string;
    name: string;
    systemPrompt: string;
    model: string | null;
    monthlyTokens: number | null;
    monthlyRequests: number | null;
    /** US dollars, over the calls whose model has a known price. */
    monthlyUsd: number | null;
    /** Access, order, names and limits (`app-rules.ts`); absent for none. */
    app?: AppRules | null;
    /** A `data:` URL, "" for none. Read by the screens, not by a call. */
    logo?: string;
}

const PROFILE_SELECT = {
    id: true,
    name: true,
    systemPrompt: true,
    model: true,
    monthlyTokens: true,
    monthlyRequests: true,
    monthlyUsd: true,
    app: true
} as const;

/** A stored row with its rules read. */
function asProfile<T extends { app?: unknown }>(row: T): Omit<T, "app"> & { app: AppRules | null } {
    return { ...row, app: readAppRules(row.app) };
}

const stored = ({ app, ...input }: ProfileInput) => ({
    ...input,
    ...(app === undefined ? {} : { app: app ?? Prisma.DbNull })
});

export interface UrlTokenView {
    id: string;
    name: string;
    prefix: string;
    tail: string;
    profileId: string | null;
    /** The organization it was made for; null for the person's own. */
    orgId: string | null;
    /** That organization's name, for the list; null for the person's own. */
    orgName: string | null;
    createdAt: string;
    lastUsedAt: string | null;
    live: boolean;
}

export interface GatewayView {
    profiles: (GatewayProfile & { createdAt: string; orgId: string | null })[];
    tokens: UrlTokenView[];
}

/** Everything the screen lists for one person, each list bounded. */
export async function gatewayView(userId: string): Promise<GatewayView> {
    const [profiles, tokens] = await Promise.all([
        prisma.polarGatewayProfile.findMany({
            where: { userId },
            orderBy: { createdAt: "asc" },
            take: PROFILES_MOST,
            select: { ...PROFILE_SELECT, logo: true, createdAt: true, orgId: true }
        }),
        prisma.polarGatewayToken.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" },
            take: TOKENS_MOST,
            select: {
                id: true,
                name: true,
                prefix: true,
                tail: true,
                profileId: true,
                orgId: true,
                org: { select: { name: true } },
                createdAt: true,
                lastUsedAt: true,
                revokedAt: true
            }
        })
    ]);
    return {
        profiles: profiles.map((row) => ({
            ...asProfile(row),
            createdAt: row.createdAt.toISOString()
        })),
        tokens: tokens.map((row) => ({
            id: row.id,
            name: row.name,
            prefix: row.prefix,
            tail: row.tail,
            profileId: row.profileId,
            orgId: row.orgId,
            orgName: row.org?.name ?? null,
            createdAt: row.createdAt.toISOString(),
            lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
            live: !row.revokedAt
        }))
    };
}

/** Why a change was refused, as a code the screen has words for. */
export type GatewayRefusal = "not_found" | "too_many";

/** Whether this person owns the profile and it belongs to the same
 *  organization as the credential it is for (`orgId`, null for the person's
 *  own); null always passes (no profile). */
export async function ownsProfile(
    userId: string,
    profileId: string | null,
    orgId: string | null = null
): Promise<boolean> {
    if (!profileId) return true;
    const row = await prisma.polarGatewayProfile.findFirst({
        where: { id: profileId, userId, orgId },
        select: { id: true }
    });
    return row !== null;
}

/** The organization one of this person's keys acts for: its binding's, or
 *  null for a key with none. */
export async function keyOrgId(userId: string, apiKeyId: string): Promise<string | null> {
    const row = await prisma.polarGatewayKey.findFirst({
        where: { apiKeyId, userId },
        select: { orgId: true }
    });
    return row?.orgId ?? null;
}

/** The organization an app is on the shelf of, while its maker is still on
 *  that roster; null for the person's own. */
export async function profileOrgId(userId: string, profileId: string): Promise<string | null> {
    const row = await prisma.polarGatewayProfile.findFirst({
        where: { id: profileId, userId },
        select: { orgId: true }
    });
    return row?.orgId && (await stillOnRoster(userId, row.orgId)) ? row.orgId : null;
}

/** Make a profile; `orgId` only for somebody the caller has checked holds
 *  that organization's `polar.manage`. */
export async function createProfile(
    userId: string,
    input: ProfileInput,
    orgId: string | null = null
): Promise<GatewayProfile | GatewayRefusal> {
    const count = await prisma.polarGatewayProfile.count({ where: { userId } });
    if (count >= PROFILES_MOST) return "too_many";
    const row = await prisma.polarGatewayProfile.create({
        data: { userId, orgId, ...stored(input) },
        select: PROFILE_SELECT
    });
    forgetBindings();
    return asProfile(row);
}

export async function updateProfile(
    userId: string,
    id: string,
    input: ProfileInput
): Promise<GatewayProfile | GatewayRefusal> {
    const result = await prisma.polarGatewayProfile.updateMany({
        where: { id, userId },
        data: stored(input)
    });
    if (result.count === 0) return "not_found";
    forgetBindings();
    const row = await prisma.polarGatewayProfile.findFirst({
        where: { id, userId },
        select: PROFILE_SELECT
    });
    return row ? asProfile(row) : "not_found";
}

/** Delete a profile, revoking every key and token bound to it first. */
export async function deleteProfile(userId: string, id: string): Promise<boolean> {
    const now = new Date();
    const deleted = await prisma.$transaction(async (tx) => {
        const owned = await tx.polarGatewayProfile.findFirst({
            where: { id, userId },
            select: { id: true }
        });
        if (!owned) return false;
        const bound = await tx.polarGatewayKey.findMany({
            where: { userId, profileId: id },
            select: { apiKeyId: true }
        });
        if (bound.length > 0) {
            await tx.apiKey.updateMany({
                where: { userId, id: { in: bound.map((row) => row.apiKeyId) }, revokedAt: null },
                data: { revokedAt: now }
            });
        }
        await tx.polarGatewayToken.updateMany({
            where: { userId, profileId: id, revokedAt: null },
            data: { revokedAt: now }
        });
        await tx.polarGatewayProfile.deleteMany({ where: { id, userId } });
        return true;
    });
    forgetBindings();
    return deleted;
}

/** Bind one of this person's API keys to a client profile, or to none. A key
 *  made under Account > API keys has no binding until it is given one, so this
 *  writes the row when there is none yet. `orgId` is the organization a new
 *  key is made for, written with the row and never changed after it: which
 *  organization a key acts for is decided once, when it is made. */
export async function setKeyProfile(
    userId: string,
    apiKeyId: string,
    profileId: string | null,
    orgId: string | null = null
): Promise<boolean> {
    const bound = await prisma.polarGatewayKey.findFirst({
        where: { apiKeyId, userId },
        select: { orgId: true }
    });
    if (!(await ownsProfile(userId, profileId, bound ? (bound.orgId ?? null) : orgId)))
        return false;
    const key = await prisma.apiKey.findFirst({
        where: { id: apiKeyId, userId },
        select: { id: true }
    });
    if (!key) return false;
    await prisma.polarGatewayKey.upsert({
        where: { apiKeyId },
        create: { apiKeyId, userId, profileId, orgId },
        update: { profileId }
    });
    forgetBindings();
    return true;
}

/** The two halves of a new URL token. Pure but random. */
export function newUrlToken(): { prefix: string; secret: string } {
    const prefix = `${URL_TOKEN_PREFIX}_${randomBytes(6).toString("base64url")}`;
    return { prefix, secret: `${prefix}.${generateToken()}` };
}

/** Make a URL token; `orgId` is the organization it is made for, already
 *  checked against the maker's memberships. */
export async function createUrlToken(
    userId: string,
    input: { name: string; profileId: string | null },
    orgId: string | null = null
): Promise<{ id: string; secret: string } | GatewayRefusal> {
    if (!(await ownsProfile(userId, input.profileId, orgId))) return "not_found";
    const count = await prisma.polarGatewayToken.count({ where: { userId, revokedAt: null } });
    if (count >= TOKENS_MOST) return "too_many";
    const { prefix, secret } = newUrlToken();
    const row = await prisma.polarGatewayToken.create({
        data: {
            userId,
            name: input.name,
            prefix,
            tokenHash: hashToken(secret),
            tail: secret.slice(-TAIL_LENGTH),
            profileId: input.profileId,
            orgId
        },
        select: { id: true }
    });
    return { id: row.id, secret };
}

export async function revokeUrlToken(userId: string, id: string): Promise<boolean> {
    const result = await prisma.polarGatewayToken.updateMany({
        where: { id, userId, revokedAt: null },
        data: { revokedAt: new Date() }
    });
    return result.count > 0;
}

/** Delete a revoked token from the list; a live one must be revoked first. */
export async function deleteUrlToken(userId: string, id: string): Promise<boolean> {
    const result = await prisma.polarGatewayToken.deleteMany({
        where: { id, userId, revokedAt: { not: null } }
    });
    return result.count > 0;
}

/** A URL token's shape, checked before anything is looked up. */
const URL_TOKEN_SHAPE = /^plt_[A-Za-z0-9_-]{8}\.[A-Za-z0-9_-]{20,200}$/;

export function looksLikeUrlToken(value: string): boolean {
    return URL_TOKEN_SHAPE.test(value);
}

/** How often a token's "last used" is written while it is in steady use. */
const LAST_USED_EVERY_MS = 60_000;
const touched = new Map<string, number>();
const TOUCHED_MOST = 10_000;

function touchToken(id: string, now: number): void {
    const last = touched.get(id);
    if (last !== undefined && now - last < LAST_USED_EVERY_MS) return;
    if (touched.size >= TOUCHED_MOST) touched.clear();
    touched.set(id, now);
    void prisma.polarGatewayToken
        .update({ where: { id }, data: { lastUsedAt: new Date(now) } })
        .catch(() => {});
}

/** A live URL token's owner, profile and organization, or null for anything else. */
export async function verifyUrlToken(
    presented: string,
    now = Date.now()
): Promise<{
    id: string;
    userId: string;
    profile: GatewayProfile | null;
    orgId: string | null;
} | null> {
    if (!looksLikeUrlToken(presented)) return null;
    const prefix = presented.slice(0, presented.indexOf("."));
    const row = await prisma.polarGatewayToken.findUnique({
        where: { prefix },
        select: {
            id: true,
            userId: true,
            tokenHash: true,
            revokedAt: true,
            orgId: true,
            profile: { select: PROFILE_SELECT },
            user: { select: { bannedAt: true } }
        }
    });
    if (!row || !tokenMatchesHash(presented, row.tokenHash)) return null;
    if (row.revokedAt || row.user.bannedAt) return null;
    touchToken(row.id, now);
    const profile = row.profile ? asProfile(row.profile) : null;
    return { id: row.id, userId: row.userId, profile, orgId: row.orgId };
}

/** How long a key's binding is trusted before it is read again. A change made
 *  in this process is seen at once; another process sees it within this. */
const BINDING_MS = 5_000;
const BINDINGS_MOST = 10_000;
/** What a key is held to: its profile, and the organization it was made for. */
export interface KeyBinding {
    profile: GatewayProfile | null;
    orgId: string | null;
}

const bindings = new Map<string, { at: number; binding: KeyBinding }>();

function forgetBindings(): void {
    bindings.clear();
    capReads.clear();
    rosters.clear();
}

/** A key's profile and organization; both null for a key with no binding (any
 *  key made outside Polar's screen, on the person's own shelf). */
export async function bindingForKey(apiKeyId: string, now = Date.now()): Promise<KeyBinding> {
    const held = bindings.get(apiKeyId);
    if (held && now - held.at < BINDING_MS) return held.binding;
    const row = await prisma.polarGatewayKey.findUnique({
        where: { apiKeyId },
        select: { orgId: true, profile: { select: PROFILE_SELECT } }
    });
    const profile = row?.profile ? asProfile(row.profile) : null;
    const binding = { profile, orgId: row?.orgId ?? null };
    if (bindings.size >= BINDINGS_MOST) bindings.clear();
    bindings.set(apiKeyId, { at: now, binding });
    return binding;
}

/** The profile a key is bound to, or null for a key with none (any key made
 *  outside Polar's screen). */
export async function profileForKey(
    apiKeyId: string,
    now = Date.now()
): Promise<GatewayProfile | null> {
    return (await bindingForKey(apiKeyId, now)).profile;
}

const rosters = new Map<string, { at: number; on: boolean }>();

/**
 * Whether this person is still the owner or a member of the organization a
 * credential was made for. Read at most every few seconds per pair, like a
 * key's binding; a deleted organization is no longer anybody's.
 */
export async function stillOnRoster(
    userId: string,
    orgId: string,
    now = Date.now()
): Promise<boolean> {
    const key = `${userId}:${orgId}`;
    const held = rosters.get(key);
    if (held && now - held.at < BINDING_MS) return held.on;
    const row = await prisma.organization.findFirst({
        where: { id: orgId, OR: [{ ownerId: userId }, { members: { some: { userId } } }] },
        select: { id: true }
    });
    const on = row !== null;
    if (rosters.size >= BINDINGS_MOST) rosters.clear();
    rosters.set(key, { at: now, on });
    return on;
}

/** What a profile has spent this month. */
export interface ProfileSpend {
    requests: number;
    tokens: number;
    usd: number;
}

const CAP_READ_MS = 5_000;
const capReads = new Map<string, { at: number; spend: ProfileSpend }>();

/** This month's spend of a profile, read at most every few seconds. */
export async function profileSpend(profileId: string, now = new Date()): Promise<ProfileSpend> {
    const held = capReads.get(profileId);
    if (held && now.getTime() - held.at < CAP_READ_MS) return held.spend;
    const totals = await prisma.polarUsage.aggregate({
        where: { profileId, createdAt: { gte: monthStart(now) } },
        _count: { _all: true },
        _sum: { inputTokens: true, outputTokens: true, costUsd: true }
    });
    const spend = {
        requests: totals._count._all,
        tokens: (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0),
        usd: totals._sum.costUsd ?? 0
    };
    if (capReads.size >= BINDINGS_MOST) capReads.clear();
    capReads.set(profileId, { at: now.getTime(), spend });
    return spend;
}

/** Whether a profile has any monthly ceiling. */
export const isCapped = (
    profile: Pick<GatewayProfile, "monthlyTokens" | "monthlyRequests" | "monthlyUsd">
): boolean =>
    profile.monthlyTokens !== null || profile.monthlyRequests !== null || profile.monthlyUsd !== null;

/** Which ceiling a spend has reached, or null. Pure. */
export function capReached(
    profile: Pick<GatewayProfile, "monthlyTokens" | "monthlyRequests" | "monthlyUsd">,
    spend: ProfileSpend
): "tokens" | "requests" | "money" | null {
    if (profile.monthlyRequests !== null && spend.requests >= profile.monthlyRequests)
        return "requests";
    if (profile.monthlyTokens !== null && spend.tokens >= profile.monthlyTokens) return "tokens";
    if (profile.monthlyUsd !== null && spend.usd >= profile.monthlyUsd) return "money";
    return null;
}

/** The profile one of this person's keys is bound to, or null for a key with none. */
export async function profileIdOfKey(userId: string, apiKeyId: string): Promise<string | null> {
    const row = await prisma.polarGatewayKey.findFirst({
        where: { apiKeyId, userId },
        select: { profileId: true }
    });
    return row?.profileId ?? null;
}

/** What has been made for one organization: live keys and URL tokens, and its profiles. */
export interface OrgGatewayCounts {
    keys: number;
    tokens: number;
    profiles: number;
}

/** Counted in the database on the organization index, never listed. */
export async function orgGatewayCounts(orgId: string): Promise<OrgGatewayCounts> {
    const [keys, tokens, profiles] = await Promise.all([
        prisma.polarGatewayKey.count({ where: { orgId, apiKey: { revokedAt: null } } }),
        prisma.polarGatewayToken.count({ where: { orgId, revokedAt: null } }),
        prisma.polarGatewayProfile.count({ where: { orgId } })
    ]);
    return { keys, tokens, profiles };
}
