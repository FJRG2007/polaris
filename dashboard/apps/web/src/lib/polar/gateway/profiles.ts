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
 * Every query names its owner, and every list is bounded. Deleting a profile
 * revokes the keys and tokens bound to it first: a client that was held to a
 * prompt must not quietly lose it.
 *
 * Server-only.
 */

import { z } from "zod";
import { randomBytes } from "node:crypto";
import { prisma } from "@polaris/db";
import { createApiKey, revokeApiKey } from "@polaris/auth";
import { generateToken, hashToken, tokenMatchesHash } from "@polaris/core/tokens";
import { monthStart } from "@/lib/polar/usage";

/** Most profiles, keys and tokens one person may hold. */
export const PROFILES_MOST = 50;
export const KEYS_MOST = 100;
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
    monthlyTokens: z.number().int().min(1).max(1e12).nullable().default(null),
    monthlyRequests: z.number().int().min(1).max(1e9).nullable().default(null)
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
}

const PROFILE_SELECT = {
    id: true,
    name: true,
    systemPrompt: true,
    model: true,
    monthlyTokens: true,
    monthlyRequests: true
} as const;

export interface GatewayKeyView {
    id: string;
    name: string;
    prefix: string;
    tail: string | null;
    profileId: string | null;
    createdAt: string;
    lastUsedAt: string | null;
    expiresAt: string | null;
    /** Revoked, switched off or past its expiry: it answers nothing. */
    live: boolean;
}

export interface UrlTokenView {
    id: string;
    name: string;
    prefix: string;
    tail: string;
    profileId: string | null;
    createdAt: string;
    lastUsedAt: string | null;
    live: boolean;
}

export interface GatewayView {
    profiles: (GatewayProfile & { createdAt: string })[];
    keys: GatewayKeyView[];
    tokens: UrlTokenView[];
}

/** Everything the screen lists for one person, each list bounded. */
export async function gatewayView(userId: string, now = new Date()): Promise<GatewayView> {
    const [profiles, keys, tokens] = await Promise.all([
        prisma.polarGatewayProfile.findMany({
            where: { userId },
            orderBy: { createdAt: "asc" },
            take: PROFILES_MOST,
            select: { ...PROFILE_SELECT, createdAt: true }
        }),
        prisma.polarGatewayKey.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" },
            take: KEYS_MOST,
            select: {
                profileId: true,
                apiKey: {
                    select: {
                        id: true,
                        name: true,
                        prefix: true,
                        tail: true,
                        createdAt: true,
                        lastUsedAt: true,
                        expiresAt: true,
                        revokedAt: true,
                        enabled: true
                    }
                }
            }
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
                createdAt: true,
                lastUsedAt: true,
                revokedAt: true
            }
        })
    ]);
    return {
        profiles: profiles.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
        keys: keys.map(({ profileId, apiKey }) => ({
            id: apiKey.id,
            name: apiKey.name,
            prefix: apiKey.prefix,
            tail: apiKey.tail,
            profileId,
            createdAt: apiKey.createdAt.toISOString(),
            lastUsedAt: apiKey.lastUsedAt?.toISOString() ?? null,
            expiresAt: apiKey.expiresAt?.toISOString() ?? null,
            live:
                !apiKey.revokedAt &&
                apiKey.enabled &&
                (!apiKey.expiresAt || apiKey.expiresAt.getTime() > now.getTime())
        })),
        tokens: tokens.map((row) => ({
            id: row.id,
            name: row.name,
            prefix: row.prefix,
            tail: row.tail,
            profileId: row.profileId,
            createdAt: row.createdAt.toISOString(),
            lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
            live: !row.revokedAt
        }))
    };
}

/** Why a change was refused, as a code the screen has words for. */
export type GatewayRefusal = "not_found" | "too_many";

/** Whether this person owns the profile; null always passes (no profile). */
async function ownsProfile(userId: string, profileId: string | null): Promise<boolean> {
    if (!profileId) return true;
    const row = await prisma.polarGatewayProfile.findFirst({ where: { id: profileId, userId }, select: { id: true } });
    return row !== null;
}

export async function createProfile(userId: string, input: ProfileInput): Promise<GatewayProfile | GatewayRefusal> {
    const count = await prisma.polarGatewayProfile.count({ where: { userId } });
    if (count >= PROFILES_MOST) return "too_many";
    const row = await prisma.polarGatewayProfile.create({ data: { userId, ...input }, select: PROFILE_SELECT });
    forgetBindings();
    return row;
}

export async function updateProfile(
    userId: string,
    id: string,
    input: ProfileInput
): Promise<GatewayProfile | GatewayRefusal> {
    const result = await prisma.polarGatewayProfile.updateMany({ where: { id, userId }, data: input });
    if (result.count === 0) return "not_found";
    forgetBindings();
    return { id, ...input };
}

/** Delete a profile, revoking every key and token bound to it first. */
export async function deleteProfile(userId: string, id: string): Promise<boolean> {
    const now = new Date();
    const deleted = await prisma.$transaction(async (tx) => {
        const owned = await tx.polarGatewayProfile.findFirst({ where: { id, userId }, select: { id: true } });
        if (!owned) return false;
        const bound = await tx.polarGatewayKey.findMany({
            where: { userId, profileId: id },
            select: { apiKeyId: true },
            take: KEYS_MOST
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

/** Make a Polaris API key scoped to `polar.use`, bound to a profile or none.
 *  The secret is returned once and never again. */
export async function createGatewayKey(
    userId: string,
    input: { name: string; profileId: string | null; expiresInDays: number }
): Promise<{ id: string; secret: string } | GatewayRefusal> {
    if (!(await ownsProfile(userId, input.profileId))) return "not_found";
    const count = await prisma.polarGatewayKey.count({ where: { userId } });
    if (count >= KEYS_MOST) return "too_many";
    const created = await createApiKey(userId, {
        name: input.name,
        description: "",
        environment: "production",
        scopes: ["polar.use"],
        groupIds: [],
        allowedCidrs: [],
        allowedCountries: [],
        allowedContinents: [],
        allowedUserAgents: [],
        deniedUserAgents: [],
        expiresInDays: input.expiresInDays
    });
    try {
        await prisma.polarGatewayKey.create({
            data: { apiKeyId: created.id, userId, profileId: input.profileId }
        });
    } catch (error) {
        // A key whose binding was not written would be a key without its
        // profile's rules: it is revoked rather than handed out.
        await revokeApiKey(userId, created.id).catch(() => {});
        throw error;
    }
    return { id: created.id, secret: created.secret };
}

/** Bind one of this person's gateway keys to another profile, or to none. */
export async function setKeyProfile(userId: string, apiKeyId: string, profileId: string | null): Promise<boolean> {
    if (!(await ownsProfile(userId, profileId))) return false;
    const result = await prisma.polarGatewayKey.updateMany({ where: { apiKeyId, userId }, data: { profileId } });
    forgetBindings();
    return result.count > 0;
}

/** Revoke one of this person's gateway keys. */
export async function revokeGatewayKey(userId: string, apiKeyId: string): Promise<boolean> {
    const row = await prisma.polarGatewayKey.findFirst({ where: { apiKeyId, userId }, select: { apiKeyId: true } });
    if (!row) return false;
    await revokeApiKey(userId, apiKeyId);
    forgetBindings();
    return true;
}

/** The two halves of a new URL token. Pure but random. */
export function newUrlToken(): { prefix: string; secret: string } {
    const prefix = `${URL_TOKEN_PREFIX}_${randomBytes(6).toString("base64url")}`;
    return { prefix, secret: `${prefix}.${generateToken()}` };
}

export async function createUrlToken(
    userId: string,
    input: { name: string; profileId: string | null }
): Promise<{ id: string; secret: string } | GatewayRefusal> {
    if (!(await ownsProfile(userId, input.profileId))) return "not_found";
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
            profileId: input.profileId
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
    const result = await prisma.polarGatewayToken.deleteMany({ where: { id, userId, revokedAt: { not: null } } });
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

/** A live URL token's owner and profile, or null for anything else. */
export async function verifyUrlToken(
    presented: string,
    now = Date.now()
): Promise<{ id: string; userId: string; profile: GatewayProfile | null } | null> {
    if (!looksLikeUrlToken(presented)) return null;
    const prefix = presented.slice(0, presented.indexOf("."));
    const row = await prisma.polarGatewayToken.findUnique({
        where: { prefix },
        select: {
            id: true,
            userId: true,
            tokenHash: true,
            revokedAt: true,
            profile: { select: PROFILE_SELECT },
            user: { select: { bannedAt: true } }
        }
    });
    if (!row || !tokenMatchesHash(presented, row.tokenHash)) return null;
    if (row.revokedAt || row.user.bannedAt) return null;
    touchToken(row.id, now);
    return { id: row.id, userId: row.userId, profile: row.profile };
}

/** How long a key's binding is trusted before it is read again. A change made
 *  in this process is seen at once; another process sees it within this. */
const BINDING_MS = 5_000;
const BINDINGS_MOST = 10_000;
const bindings = new Map<string, { at: number; profile: GatewayProfile | null }>();

function forgetBindings(): void {
    bindings.clear();
    capReads.clear();
}

/** The profile a key is bound to, or null for a key with none (any key made
 *  outside Polar's screen). */
export async function profileForKey(apiKeyId: string, now = Date.now()): Promise<GatewayProfile | null> {
    const held = bindings.get(apiKeyId);
    if (held && now - held.at < BINDING_MS) return held.profile;
    const row = await prisma.polarGatewayKey.findUnique({
        where: { apiKeyId },
        select: { profile: { select: PROFILE_SELECT } }
    });
    const profile = row?.profile ?? null;
    if (bindings.size >= BINDINGS_MOST) bindings.clear();
    bindings.set(apiKeyId, { at: now, profile });
    return profile;
}

/** What a profile has spent this month. */
export interface ProfileSpend {
    requests: number;
    tokens: number;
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
        _sum: { inputTokens: true, outputTokens: true }
    });
    const spend = {
        requests: totals._count._all,
        tokens: (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0)
    };
    if (capReads.size >= BINDINGS_MOST) capReads.clear();
    capReads.set(profileId, { at: now.getTime(), spend });
    return spend;
}

/** Which ceiling a spend has reached, or null. Pure. */
export function capReached(
    profile: Pick<GatewayProfile, "monthlyTokens" | "monthlyRequests">,
    spend: ProfileSpend
): "tokens" | "requests" | null {
    if (profile.monthlyRequests !== null && spend.requests >= profile.monthlyRequests) return "requests";
    if (profile.monthlyTokens !== null && spend.tokens >= profile.monthlyTokens) return "tokens";
    return null;
}
