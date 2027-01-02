"use server";

/**
 * An app's own page: its keys (create, rotate, revoke) and one real request
 * to try it. A key's secret is returned once, by the action that made it.
 * Every action names the signed-in person's own app and key.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { createApiKeySchema } from "@polaris/core";
import { rateLimit } from "@/lib/rate-limit-service";
import * as pages from "@/lib/polar/gateway/app-page";
import * as store from "@/lib/polar/gateway/profiles";
import { mayMakeSecret } from "@/lib/polar/gateway/secrets";
import { tryApp, type AppTry } from "@/lib/polar/gateway/app-try";
import { gatewayCaller, type Result } from "@/lib/polar/gateway/caller";
import { createApiKey, revokeApiKey, scopesAvailableTo } from "@polaris/auth";

const idSchema = z.string().uuid();
const nameSchema = z.string().trim().min(1).max(60);
const trySchema = z.object({
    model: z.string().trim().max(300),
    prompt: z.string().trim().min(1).max(4000)
});
/** Requests one person may try from the screen a minute. */
const TRIES_PER_MINUTE = 20;

export async function readApp(appId: unknown): Promise<Result<pages.AppPageData>> {
    const who = await gatewayCaller(false);
    if ("error" in who) return { ok: false, error: who.error };
    const id = idSchema.safeParse(appId);
    const data = id.success ? await pages.appPageData(who.user.id, id.data) : null;
    if (!data) return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    return { ok: true, value: data };
}

/** The signed-in person's app, when they may still act for its organization. */
async function ownApp(userId: string, appId: unknown) {
    const id = idSchema.safeParse(appId);
    if (!id.success) return null;
    const row = await prisma.polarGatewayProfile.findFirst({
        where: { id: id.data, userId },
        select: { id: true, orgId: true }
    });
    if (!row) return null;
    if (row.orgId && !(await store.stillOnRoster(userId, row.orgId))) return null;
    return row;
}

export async function createAppKey(appId: unknown, name: unknown): Promise<Result<string>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = nameSchema.safeParse(name);
    const app = await ownApp(who.user.id, appId);
    if (!parsed.success || !app) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const allowed = await scopesAvailableTo(who.user.id, who.user.isAdmin);
    if (!allowed.includes("polar.use"))
        return { ok: false, error: who.t("gatewayApi.errors.noAccess") };
    const refused = await mayMakeSecret(who.user, who.t);
    if (refused) return { ok: false, error: refused };
    const key = await createApiKey(
        who.user.id,
        createApiKeySchema.parse({ name: parsed.data, scopes: ["polar.use"] })
    );
    // A key that could not be held to the app must not exist without its rules.
    if (!(await store.setKeyProfile(who.user.id, key.id, app.id, app.orgId))) {
        await revokeApiKey(who.user.id, key.id);
        return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    }
    await recordAudit({
        actorId: who.user.id,
        action: "account.api-key.created",
        targetType: "apiKey",
        targetId: key.id,
        metadata: { scopes: ["polar.use"], app: app.id }
    });
    return { ok: true, value: key.secret };
}

/** The key of this app, with everything a replacement must keep. */
async function appKey(userId: string, appId: string, keyId: unknown) {
    const id = idSchema.safeParse(keyId);
    if (!id.success) return null;
    const bound = await prisma.polarGatewayKey.findFirst({
        where: { userId, profileId: appId, apiKeyId: id.data },
        select: { apiKey: { include: { groups: { select: { groupId: true } } } } }
    });
    return bound?.apiKey ?? null;
}

/** A new secret with the same reach and restrictions; the old one stops at once. */
export async function rotateAppKey(appId: unknown, keyId: unknown): Promise<Result<string>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const app = await ownApp(who.user.id, appId);
    const old = app ? await appKey(who.user.id, app.id, keyId) : null;
    if (!app || !old || old.revokedAt)
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    const refused = await mayMakeSecret(who.user, who.t);
    if (refused) return { ok: false, error: refused };
    const held = new Set<string>(await scopesAvailableTo(who.user.id, who.user.isAdmin));
    const list = (value: string): string[] => {
        const parsed = z.array(z.string()).safeParse(JSON.parse(value || "[]"));
        return parsed.success ? parsed.data : [];
    };
    const key = await createApiKey(who.user.id, {
        ...createApiKeySchema.parse({ name: old.name, scopes: ["polar.use"] }),
        scopes: list(old.scopes).filter((scope) => held.has(scope)) as never,
        allowedCidrs: list(old.allowedCidrs),
        allowedCountries: list(old.allowedCountries) as never,
        allowedContinents: list(old.allowedContinents) as never,
        allowedUserAgents: list(old.allowedUserAgents),
        deniedUserAgents: list(old.deniedUserAgents),
        groupIds: old.groups.map((group) => group.groupId)
    });
    // The description, the expiry and an off switch come over as they were.
    await prisma.apiKey.update({
        where: { id: key.id },
        data: {
            description: old.description,
            environment: old.environment,
            expiresAt: old.expiresAt,
            enabled: old.enabled
        }
    });
    if (!(await store.setKeyProfile(who.user.id, key.id, app.id, app.orgId))) {
        await revokeApiKey(who.user.id, key.id);
        return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    }
    await revokeApiKey(who.user.id, old.id);
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.key.rotated",
        targetType: "apiKey",
        targetId: key.id,
        metadata: { replaced: old.id, app: app.id }
    });
    return { ok: true, value: key.secret };
}

export async function revokeAppKey(appId: unknown, keyId: unknown): Promise<Result<null>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const app = await ownApp(who.user.id, appId);
    const key = app ? await appKey(who.user.id, app.id, keyId) : null;
    if (!app || !key) return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    await revokeApiKey(who.user.id, key.id);
    await recordAudit({
        actorId: who.user.id,
        action: "account.api-key.revoked",
        targetType: "apiKey",
        targetId: key.id,
        metadata: { app: app.id }
    });
    return { ok: true, value: null };
}

export async function tryAppRequest(appId: unknown, input: unknown): Promise<Result<AppTry>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = trySchema.safeParse(input);
    const app = await ownApp(who.user.id, appId);
    const data = app ? await pages.appPageData(who.user.id, app.id) : null;
    if (!parsed.success || !data) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const limited = await rateLimit(`polar-app-try:${who.user.id}`, TRIES_PER_MINUTE, 60_000);
    if (!limited.ok) return { ok: false, error: who.t("gatewayApi.errors.rateLimited") };
    const answer = await tryApp(
        who.user.id,
        data.profile,
        parsed.data,
        AbortSignal.timeout(90_000)
    ).catch((error: unknown) => {
        console.error("polar gateway: try failed", error instanceof Error ? error.message : error);
        return null;
    });
    if (!answer) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    return { ok: true, value: answer };
}
