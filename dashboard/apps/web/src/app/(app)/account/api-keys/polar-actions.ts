"use server";

/**
 * Account > API keys, the Polar part: the client profiles a key or URL token is
 * held to, and the URL tokens themselves. A token's secret is returned once, by
 * the action that made it, and never read back. Somebody viewing as another
 * account reads, and never writes. Keys themselves are made with the rest of the
 * account's keys; only their profile is chosen here.
 */

import { z } from "zod";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordAudit } from "@/lib/audit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { requireUser } from "@/lib/session";
import * as store from "@/lib/polar/gateway/profiles";
import * as apps from "@/lib/polar/gateway/app-connections";
import type { AppConnectionChoice } from "@/lib/polar/gateway/app-rules";
import { actingOrgId, mayManageOrgPolar } from "@/lib/polar/acting-org";
import { gatewayCaller, type Result } from "@/lib/polar/gateway/caller";

/** Secrets one account may make an hour. */
const SECRETS_PER_HOUR = 30;

const idSchema = z.string().uuid();
const nameSchema = z.string().trim().min(1).max(60);
const profileIdSchema = z.string().uuid().nullable();

export async function refreshGateway(): Promise<Result<store.GatewayView>> {
    const who = await gatewayCaller(false);
    if ("error" in who) return { ok: false, error: who.error };
    return { ok: true, value: await store.gatewayView(who.user.id) };
}

/** The connections and models an app may be given: the person's own and those
 *  granted to them. */
export async function appChoices(): Promise<Result<AppConnectionChoice[]>> {
    const who = await gatewayCaller(false);
    if ("error" in who) return { ok: false, error: who.error };
    return { ok: true, value: await apps.appConnectionChoices(who.user.id) };
}

export async function saveProfile(
    id: unknown,
    input: unknown
): Promise<Result<store.GatewayProfile>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = store.profileInputSchema.safeParse(input);
    const target = id === null ? { success: true as const, data: null } : idSchema.safeParse(id);
    if (!parsed.success || !target.success)
        return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const rules = parsed.data.app;
    if (rules && !apps.rulesWithin(rules, await apps.appConnectionChoices(who.user.id)))
        return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const saved = target.data
        ? await store.updateProfile(who.user.id, target.data, parsed.data)
        : await store.createProfile(who.user.id, parsed.data, await profileOrg(who.user));
    if (typeof saved === "string") return { ok: false, error: who.t(`gatewayApi.errors.${saved}`) };
    return { ok: true, value: saved };
}

export async function deleteProfile(id: unknown): Promise<Result<null>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.deleteProfile(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.profile.deleted",
        targetType: "polarGatewayProfile",
        targetId: target.data
    });
    return { ok: true, value: null };
}

/** The organization a new profile is made for: the shelf's, and only for
 *  somebody who may set that organization's Polar rules. Anybody else's
 *  profile is their own, wherever they made it. */
async function profileOrg(user: { id: string; isAdmin: boolean }): Promise<string | null> {
    const orgId = await actingOrgId(user.id);
    return orgId && (await mayManageOrgPolar(user, orgId)) ? orgId : null;
}

/** The gate every secret passes: a new device waits, and a burst is refused. */
async function mayMakeSecret(
    user: Awaited<ReturnType<typeof requireUser>>,
    t: (key: "gatewayApi.errors.rateLimited") => string
) {
    const blocked = await newDeviceRefusal(user);
    if (blocked) return blocked;
    const limited = await rateLimit(
        `polar-gateway-secrets:${user.id}`,
        SECRETS_PER_HOUR,
        3_600_000
    );
    return limited.ok ? null : t("gatewayApi.errors.rateLimited");
}

const tokenSchema = z.object({ name: nameSchema, profileId: profileIdSchema });

export async function createUrlToken(
    input: unknown
): Promise<Result<{ id: string; secret: string }>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const parsed = tokenSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    const refused = await mayMakeSecret(who.user, who.t);
    if (refused) return { ok: false, error: refused };
    const created = await store.createUrlToken(
        who.user.id,
        parsed.data,
        await actingOrgId(who.user.id)
    );
    if (typeof created === "string")
        return { ok: false, error: who.t(`gatewayApi.errors.${created}`) };
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.token.created",
        targetType: "polarGatewayToken",
        targetId: created.id
    });
    return { ok: true, value: created };
}

export async function revokeUrlToken(id: unknown): Promise<Result<null>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.revokeUrlToken(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    await recordAudit({
        actorId: who.user.id,
        action: "polar.gateway.token.revoked",
        targetType: "polarGatewayToken",
        targetId: target.data
    });
    return { ok: true, value: null };
}

export async function deleteUrlToken(id: unknown): Promise<Result<null>> {
    const who = await gatewayCaller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const target = idSchema.safeParse(id);
    if (!target.success) return { ok: false, error: who.t("gatewayApi.errors.invalid") };
    if (!(await store.deleteUrlToken(who.user.id, target.data))) {
        return { ok: false, error: who.t("gatewayApi.errors.not_found") };
    }
    return { ok: true, value: null };
}
