"use server";

/**
 * API key actions. A key is a credential, so creation is the only path that ever
 * returns a secret and it does so exactly once - nothing here can read an
 * existing key back.
 *
 * Scopes are re-checked against what the caller actually holds: the dialog only
 * offers permissions the user has, but the server is what enforces that a key
 * cannot be minted with more reach than its owner.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@polaris/db";
import {
    createApiKey,
    deleteApiKey,
    revokeApiKey,
    scopesAvailableTo,
    setApiKeyEnabled,
    updateApiKey
} from "@polaris/auth";
import { createApiKeySchema, updateApiKeySchema } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { firstIssue, localized } from "../security/action-messages";
import { newDeviceRefusal } from "@/lib/device-grace";
import { polarAccessFor } from "@/lib/polar/access";
import { actingOrgId } from "@/lib/polar/acting-org";
import { keyOrgId, ownsProfile, setKeyProfile } from "@/lib/polar/gateway/profiles";

/**
 * The client profile a key was given in the form, which only means something
 * for a key that may use Polar. `undefined` leaves the key's profile as
 * it is; `null` takes it off. A profile that is not the caller's, or belongs to
 * another organization than the key acts for (`orgOf`), is refused before
 * anything is written.
 */
async function polarProfileOf(
    userId: string,
    scopes: readonly string[],
    input: unknown,
    orgOf: () => Promise<string | null>
): Promise<{ profileId: string | null | undefined; orgId: string | null } | { error: string }> {
    const raw = (input as { polarProfileId?: unknown } | null)?.polarProfileId;
    const parsed = z.string().uuid().nullable().optional().safeParse(raw);
    if (!parsed.success)
        return { error: (await getTranslations("account"))("errors.checkProfile") };
    const use = scopes.includes("polar.use") && (await polarAccessFor(userId)).use;
    if (!use) return { profileId: undefined, orgId: null };
    const orgId = await orgOf();
    const profileId = parsed.data;
    if (profileId && !(await ownsProfile(userId, profileId, orgId))) {
        return { error: (await getTranslations("account"))("errors.checkProfile") };
    }
    return { profileId, orgId };
}

export async function createApiKeyAction(
    input: unknown
): Promise<{ secret?: string; prefix?: string; error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = createApiKeySchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");

    const allowed = new Set(await scopesAvailableTo(user.id, user.isAdmin));
    const scopes = parsed.data.scopes.filter((scope) => allowed.has(scope));
    if (scopes.length === 0)
        return { error: (await getTranslations("account"))("apiKeys.form.noneHeld") };

    // A Polar key made on an organization's shelf acts for that organization,
    // decided once, here: its rules apply to the key from its first call.
    const polar = await polarProfileOf(user.id, scopes, input, () => actingOrgId(user.id));
    if ("error" in polar) return { error: polar.error };
    const orgId = polar.orgId;
    const created = await createApiKey(user.id, { ...parsed.data, scopes });
    if (polar.profileId || orgId)
        await setKeyProfile(user.id, created.id, polar.profileId ?? null, orgId);
    await recordAudit({
        actorId: user.id,
        action: "account.api-key.created",
        targetType: "apiKey",
        targetId: created.id,
        metadata: orgId ? { scopes, orgId } : { scopes }
    });
    revalidatePath("/account/api-keys");
    return { secret: created.secret, prefix: created.prefix };
}

/**
 * Change a key that already exists - everything except the secret.
 *
 * The same scope check as creating one, and for the same reason: a key must
 * never carry more than its owner holds, and an edit is the obvious way to try
 * to give it more. What the dialog offered is not what is trusted.
 */
export async function updateApiKeyAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = updateApiKeySchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");

    const allowed = new Set(await scopesAvailableTo(user.id, user.isAdmin));
    const scopes = parsed.data.scopes.filter((scope) => allowed.has(scope));
    if (scopes.length === 0)
        return { error: (await getTranslations("account"))("apiKeys.form.noneHeld") };

    const polar = await polarProfileOf(user.id, scopes, input, () =>
        keyOrgId(user.id, parsed.data.id)
    );
    if ("error" in polar) return { error: polar.error };
    await updateApiKey(user.id, { ...parsed.data, scopes });
    if (polar.profileId !== undefined)
        await setKeyProfile(user.id, parsed.data.id, polar.profileId);
    await recordAudit({
        actorId: user.id,
        action: "account.api-key.updated",
        targetType: "apiKey",
        targetId: parsed.data.id,
        metadata: { scopes }
    });
    revalidatePath("/account/api-keys");
    return {};
}

export async function revokeApiKeyAction(id: string): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    await revokeApiKey(user.id, String(id));
    await recordAudit({
        actorId: user.id,
        action: "account.api-key.revoked",
        targetType: "apiKey",
        targetId: String(id)
    });
    revalidatePath("/account/api-keys");
    return {};
}

export async function deleteApiKeyAction(id: string): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    await deleteApiKey(user.id, String(id));
    await recordAudit({
        actorId: user.id,
        action: "account.api-key.deleted",
        targetType: "apiKey",
        targetId: String(id)
    });
    revalidatePath("/account/api-keys");
    return {};
}

const deleteApiKeysSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) });

/**
 * Delete several of this account's keys at once. Each id is looked up against
 * the signed-in person first, so a key that is not theirs is skipped rather than
 * touched, and the result names only the keys that went.
 */
export async function deleteApiKeysAction(
    input: unknown
): Promise<{ done: string[]; error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ done: [] as string[], error: blocked });
    const parsed = deleteApiKeysSchema.safeParse(input);
    if (!parsed.success)
        return { done: [], error: (await getTranslations("account"))("apiKeys.list.bulkGone") };
    const owned = await prisma.apiKey.findMany({
        where: { id: { in: [...new Set(parsed.data.ids)] }, userId: user.id },
        select: { id: true }
    });
    const done: string[] = [];
    for (const { id } of owned) {
        await deleteApiKey(user.id, id);
        await recordAudit({
            actorId: user.id,
            action: "account.api-key.deleted",
            targetType: "apiKey",
            targetId: id
        });
        done.push(id);
    }
    revalidatePath("/account/api-keys");
    return { done };
}

const toggleApiKeySchema = z.object({ id: z.string().uuid(), enabled: z.boolean() });

/**
 * Switch a key off, or back on. Off is refused by the API exactly like a revoked
 * key, without losing the key: switching it back on is all it takes. A revoked
 * key cannot be switched back on, and says so.
 */
export async function toggleApiKeyAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = toggleApiKeySchema.safeParse(input);
    const t = await getTranslations("account");
    if (!parsed.success) return { error: t("apiKeys.list.toggleGone") };

    if (!(await setApiKeyEnabled(user.id, parsed.data.id, parsed.data.enabled))) {
        return { error: t("apiKeys.list.toggleGone") };
    }
    await recordAudit({
        actorId: user.id,
        action: `account.api-key.${parsed.data.enabled ? "enabled" : "disabled"}`,
        targetType: "apiKey",
        targetId: parsed.data.id
    });
    revalidatePath("/account/api-keys");
    return {};
}
