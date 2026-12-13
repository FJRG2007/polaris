"use server";

/**
 * The AI provider keys the deployment itself holds.
 *
 * The gate, and nothing else: a key here is spent by anybody the administrator
 * shares it with, so every action establishes an administrator first and then
 * hands the writes the deployment's own rows. The writes are the same ones an
 * account's screen uses, which is what keeps a credential stored here checked
 * exactly as carefully as one somebody brings themselves.
 */

import { z } from "zod";
import type { ListPage } from "@/components/paged-list/use-paged-list";
import { answerProvidersPage, type ProviderTableRow } from "@/lib/polar/providers-table";
import type { AudiencePage } from "@/lib/agents/key-audience-read";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import {
    addCustomProvider,
    listCustomProviders,
    removeCustomProvider,
    type CustomProviderRefusal,
    type CustomProviderView
} from "@/lib/integrations/provider-catalog";
import { instanceScope } from "./scope";
import { providerRow, type ProviderRow } from "@/lib/agents/model-key-providers";
import { rateLimit } from "@/lib/rate-limit-service";
import { providerDiscoverySchema } from "@/lib/integrations/custom-provider-schema";
import { discoverProvider, type Discovery } from "@/lib/integrations/provider-discovery";
import {
    addKey,
    editKey,
    limitKey,
    removeKey,
    removeKeys,
    reorderKeys,
    reviveKey,
    toggleKey,
    toggleKeys,
    setKeyAudience,
    searchKeyAudience,
    type BulkKeyResult,
    type KeyActionResult
} from "@/lib/agents/model-key-actions";

const scope = instanceScope;

export async function addInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return addKey(await scope(), input);
}

export async function updateInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return editKey(await scope(), input);
}

export async function deleteInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return removeKey(await scope(), input);
}

export async function deleteInstanceModelKeysAction(input: unknown): Promise<BulkKeyResult> {
    return removeKeys(await scope(), input);
}

export async function toggleInstanceModelKeysAction(input: unknown): Promise<BulkKeyResult> {
    return toggleKeys(await scope(), input);
}

export async function reorderInstanceModelKeysAction(input: unknown): Promise<KeyActionResult> {
    return reorderKeys(await scope(), input);
}

export async function toggleInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return toggleKey(await scope(), input);
}

export async function limitInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return limitKey(await scope(), input);
}

export async function reviveInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return reviveKey(await scope(), input);
}

// ---------------------------------------------------------------------------
// Operator-added providers
// ---------------------------------------------------------------------------

/** Why an add or a remove was refused: the dialog words each one. */
export type CustomProviderActionResult =
    | { ok: true; provider: CustomProviderView; row: ProviderRow }
    | { ok: false; reason: CustomProviderRefusal | "failed" };

/** Store an OpenAI- or Anthropic-compatible endpoint as a provider. */
export async function addCustomProviderAction(input: unknown): Promise<CustomProviderActionResult> {
    const admin = await requireAdmin();
    try {
        const result = await addCustomProvider(input, admin.id);
        if (!result.ok) return result;
        const provider = (await listCustomProviders()).find((row) => row.slug === result.slug);
        if (!provider) return { ok: false, reason: "failed" };
        await recordAudit({
            actorId: admin.id,
            action: "integrations.provider.add",
            targetType: "modelProvider",
            targetId: provider.slug,
            metadata: { name: provider.name, wire: provider.wire }
        });
        revalidatePath("/admin/apps/polar/settings/providers");
        // The row a key dialog opens on, read after the catalog took it in.
        return {
            ok: true,
            provider,
            row: providerRow(provider.slug, { name: provider.name, freeTier: null })
        };
    } catch (error) {
        console.error("polaris: custom provider not stored", error);
        return { ok: false, reason: "failed" };
    }
}

/** Looks one administrator may start in a minute: each is a handful of
 *  requests to somebody else's server. */
const DISCOVERIES_PER_MINUTE = 10;

export type DiscoverActionResult =
    | { ok: true; discovery: Discovery; baseUrl: string }
    | { ok: false; reason: "invalid" | "limited" | "failed" };

/**
 * Find out what an endpoint speaks before it is added. The key, when one is
 * typed, is only sent to that endpoint for the look: it is not stored, and
 * nothing here logs it.
 */
export async function discoverCustomProviderAction(input: unknown): Promise<DiscoverActionResult> {
    const admin = await requireAdmin();
    const parsed = providerDiscoverySchema.safeParse(input);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    const limit = await rateLimit(`provider-discovery:${admin.id}`, DISCOVERIES_PER_MINUTE, 60_000);
    if (!limit.ok) return { ok: false, reason: "limited" };
    try {
        const discovery = await discoverProvider(parsed.data.baseUrl, parsed.data.key);
        return { ok: true, discovery, baseUrl: parsed.data.baseUrl };
    } catch (error) {
        console.error(
            "polaris: provider discovery failed",
            error instanceof Error ? error.name : "error"
        );
        return { ok: false, reason: "failed" };
    }
}

const removeSchema = z.object({ slug: z.string().trim().min(1).max(80) });

/** Remove an operator-added provider. Its stored keys stay, unusable, until removed. */
export async function removeCustomProviderAction(
    input: unknown
): Promise<{ ok: true } | { ok: false; reason: "invalid" | "failed" }> {
    const admin = await requireAdmin();
    const parsed = removeSchema.safeParse(input);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    try {
        if (!(await removeCustomProvider(parsed.data.slug)))
            return { ok: false, reason: "invalid" };
        await recordAudit({
            actorId: admin.id,
            action: "integrations.provider.remove",
            targetType: "modelProvider",
            targetId: parsed.data.slug
        });
        revalidatePath("/admin/apps/polar/settings/providers");
        return { ok: true };
    } catch (error) {
        console.error("polaris: custom provider not removed", error);
        return { ok: false, reason: "failed" };
    }
}

/** One page of the deployment's providers table. */
export async function instanceProvidersPageAction(
    cursor: unknown,
    params: unknown,
    limit?: unknown
): Promise<ListPage<ProviderTableRow> | { error: string }> {
    return answerProvidersPage((await scope()).owner, cursor, params, limit);
}

/** Who may spend one of the deployment's keys. */
export async function audienceInstanceModelKeyAction(input: unknown): Promise<KeyActionResult> {
    return setKeyAudience(await scope(), input);
}

/** The groups, roles and teams the "Available to" picker offers. */
export async function searchInstanceKeyAudienceAction(input: unknown): Promise<AudiencePage> {
    return searchKeyAudience(await scope(), input);
}
