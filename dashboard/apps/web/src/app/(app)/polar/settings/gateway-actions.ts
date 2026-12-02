"use server";

/**
 * Polar settings > API: the person's gateway keys, URL tokens and client
 * profiles, and - for an administrator - the deployment's cache and Ollama
 * options. A secret is returned once, by the action that made it, and never
 * read back. Somebody viewing as another account reads, and never writes.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordAudit } from "@/lib/audit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import * as store from "@/lib/polar/gateway/profiles";
import { gatewaySettingsInput, saveGatewaySettings, type GatewaySettings } from "@/lib/polar/gateway/settings";
import { API_KEY_EXPIRY_CHOICES } from "@polaris/core";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Secrets one account may make an hour, keys and tokens together. */
const SECRETS_PER_HOUR = 30;

type Who =
    | { error: string }
    | { user: Awaited<ReturnType<typeof requireUser>>; t: NamespaceTranslator<"polar"> };

async function caller(write: boolean): Promise<Who> {
    const t = await getTranslations("polar");
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    if (!access.use) return { error: t("gatewayApi.errors.noAccess") };
    if (write && user.viewingAs) return { error: t("gatewayApi.errors.viewingAs") };
    return { user, t };
}

const idSchema = z.string().uuid();
const nameSchema = z.string().trim().min(1).max(60);
const profileIdSchema = z.string().uuid().nullable();

export async function refreshGateway(): Promise<Result<store.GatewayView>> {
    const who = await caller(false);
    if ("error" in who) return { ok: false, error: who.error };
    return { ok: true, value: await store.gatewayView(who.user.id) };
}

export async function saveProfile(id: unknown, input: unknown): Promise<Result<store.GatewayProfile>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = store.profileInputSchema.safeParse(input);
    const target = id === null ? { success: true as const, data: null } : idSchema.safeParse(id);
    if (!parsed.success || !target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const saved = target.data
        ? await store.updateProfile(who.user.id, target.data, parsed.data)
        : await store.createProfile(who.user.id, parsed.data);
    if (typeof saved === "string") return { ok: false, error: who.t(`gatewayApi.errors.${saved}`) };
    return { ok: true, value: saved };
}

export async function deleteProfile(id: unknown): Promise<Result<null>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.deleteProfile(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    await recordAudit({ actorId: who.user.id, action: "polar.gateway.profile.deleted", targetType: "polarGatewayProfile", targetId: target.data });
    return { ok: true, value: null };
}

/** The gate every secret passes: a new device waits, and a burst is refused. */
async function mayMakeSecret(user: Awaited<ReturnType<typeof requireUser>>, t: (key: "gatewayApi.errors.rateLimited") => string) {
    const blocked = await newDeviceRefusal(user);
    if (blocked) return blocked;
    const limited = await rateLimit(`polar-gateway-secrets:${user.id}`, SECRETS_PER_HOUR, 3_600_000);
    return limited.ok ? null : t("gatewayApi.errors.rateLimited");
}

const keySchema = z.object({
    name: nameSchema,
    profileId: profileIdSchema,
    expiresInDays: z
        .number()
        .int()
        .refine((value) => (API_KEY_EXPIRY_CHOICES as readonly number[]).includes(value))
});

export async function createGatewayKey(input: unknown): Promise<Result<{ id: string; secret: string }>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = keySchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const refused = await mayMakeSecret(who.user, who.t);
    if (refused) return { ok: false, error: refused };
    const created = await store.createGatewayKey(who.user.id, parsed.data);
    if (typeof created === "string") return { ok: false, error: who.t(`gatewayApi.errors.${created}`) };
    await recordAudit({
        actorId: who.user.id,
        action: "account.api-key.created",
        targetType: "apiKey",
        targetId: created.id,
        metadata: { scopes: ["polar.use"], from: "polar.gateway", profileId: parsed.data.profileId }
    });
    return { ok: true, value: created };
}

export async function setKeyProfile(apiKeyId: unknown, profileId: unknown): Promise<Result<null>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const key = idSchema.safeParse(apiKeyId);
    const profile = profileIdSchema.safeParse(profileId);
    if (!key.success || !profile.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.setKeyProfile(who.user.id, key.data, profile.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    return { ok: true, value: null };
}

export async function revokeGatewayKey(apiKeyId: unknown): Promise<Result<null>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const key = idSchema.safeParse(apiKeyId);
    if (!key.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.revokeGatewayKey(who.user.id, key.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    await recordAudit({ actorId: who.user.id, action: "account.api-key.revoked", targetType: "apiKey", targetId: key.data });
    return { ok: true, value: null };
}

const tokenSchema = z.object({ name: nameSchema, profileId: profileIdSchema });

export async function createUrlToken(input: unknown): Promise<Result<{ id: string; secret: string }>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = tokenSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const refused = await mayMakeSecret(who.user, who.t);
    if (refused) return { ok: false, error: refused };
    const created = await store.createUrlToken(who.user.id, parsed.data);
    if (typeof created === "string") return { ok: false, error: who.t(`gatewayApi.errors.${created}`) };
    await recordAudit({ actorId: who.user.id, action: "polar.gateway.token.created", targetType: "polarGatewayToken", targetId: created.id });
    return { ok: true, value: created };
}

export async function revokeUrlToken(id: unknown): Promise<Result<null>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.revokeUrlToken(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    await recordAudit({ actorId: who.user.id, action: "polar.gateway.token.revoked", targetType: "polarGatewayToken", targetId: target.data });
    return { ok: true, value: null };
}

export async function deleteUrlToken(id: unknown): Promise<Result<null>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.deleteUrlToken(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    return { ok: true, value: null };
}

/** The deployment's gateway options. Administrators only. */
export async function saveGatewayOptions(input: unknown): Promise<Result<GatewaySettings>> {
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    if (!who.user.isAdmin) return { ok: false, error: who.t("gatewayApi.errors.adminOnly") };
    const parsed = gatewaySettingsInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const saved = await saveGatewaySettings(parsed.data);
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.settings.updated",
        targetType: "setting",
        targetId: "polar.gateway",
        metadata: { cache: saved.cache.enabled, ollama: saved.ollama.mode }
    });
    return { ok: true, value: saved };
}
