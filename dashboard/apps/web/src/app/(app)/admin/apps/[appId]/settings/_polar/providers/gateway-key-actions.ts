"use server";

/**
 * The deployment's gateway key tools: importing and exporting its own keys,
 * how calls spread over them, which keyless providers are on, and where
 * budget alerts are also posted. Every action establishes an administrator
 * first through the screen's shared `instanceScope()`.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { instanceScope } from "./scope";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { setSetting } from "@/lib/setting-store";
import { refreshEndpointModels } from "@/lib/agents/endpoint-models";
import { enabledKeyless, resetKeyless, setEnabledKeyless, KEYLESS_PROVIDERS } from "@/lib/polar/keyless";
import { BUDGET_WEBHOOK_SETTING, webhookAddressOf } from "@/lib/agents/key-budget-alerts";
import {
    chooseStrategy,
    exportKeys,
    importKeys,
    previewImport,
    type ExportResult,
    type ImportPreview,
    type ImportResult
} from "@/lib/agents/key-transfer-actions";

const scope = instanceScope;

export async function previewInstanceKeyImportAction(input: unknown): Promise<ImportPreview> {
    return previewImport(await scope(), input);
}

export async function importInstanceKeysAction(input: unknown): Promise<ImportResult> {
    return importKeys(await scope(), input);
}

export async function exportInstanceKeysAction(input: unknown): Promise<ExportResult> {
    return exportKeys(await scope(), input);
}

export async function setInstanceKeyStrategyAction(input: unknown): Promise<{ error?: string }> {
    return chooseStrategy(await scope(), input);
}

const SETTINGS_PER_MINUTE = 20;

/** Switch the keyless providers on and off, all at once as the card lists them. */
export async function setKeylessProvidersAction(input: unknown): Promise<{ error?: string; enabled?: string[] }> {
    const at = await scope();
    const t = await readerWords("polar");
    const parsed = z
        .object({ slugs: z.array(z.string().max(60)).max(KEYLESS_PROVIDERS.length) })
        .safeParse(input);
    if (!parsed.success) return { error: t("gatewayKeys.errors.failed") };
    const limited = await rateLimit(`polar-keyless:${at.actorId}`, SETTINGS_PER_MINUTE, 60_000);
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };
    resetKeyless();
    const before = await enabledKeyless();
    const enabled = await setEnabledKeyless(parsed.data.slugs);
    const added = [...enabled].filter((slug) => !before.has(slug));
    // A provider reached by its own endpoint lists its models only once read;
    // left running, since the switch does not wait on somebody else's server.
    if (added.length > 0) void refreshEndpointModels(added).catch(() => 0);
    await recordAudit({
        actorId: at.actorId,
        action: "instance.ai-keyless.set",
        targetType: "instance",
        metadata: { enabled: [...enabled] }
    });
    revalidatePath(at.path);
    return { enabled: [...enabled] };
}

/** Where budget alerts are also posted, or nowhere when the address is empty. */
export async function setBudgetWebhookAction(input: unknown): Promise<{ error?: string }> {
    const at = await scope();
    const t = await readerWords("polar");
    const parsed = z.object({ url: z.string().trim().max(2_000) }).safeParse(input);
    if (!parsed.success) return { error: t("gatewayKeys.webhook.invalid") };
    const limited = await rateLimit(`polar-budget-webhook:${at.actorId}`, SETTINGS_PER_MINUTE, 60_000);
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };
    const url = parsed.data.url;
    if (url !== "" && !webhookAddressOf(url)) return { error: t("gatewayKeys.webhook.invalid") };
    await setSetting(BUDGET_WEBHOOK_SETTING, url === "" ? null : url);
    await recordAudit({
        actorId: at.actorId,
        action: "instance.ai-key.budget-webhook",
        targetType: "instance",
        // The host only: a webhook address can carry a token in its path.
        metadata: { host: url ? new URL(url).host : null }
    });
    revalidatePath(at.path);
    return {};
}
