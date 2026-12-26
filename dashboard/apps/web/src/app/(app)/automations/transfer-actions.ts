"use server";

/** Server actions for exporting, importing and keeping templates of automations. */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as access from "@/lib/automations/access";
import { requirePermissionAny } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import type { Shelf } from "@/lib/automations/runner";
import * as transfer from "@/lib/automations/transfer";
import type { RunActor } from "@/lib/automations/types";
import * as templates from "@/lib/automations/templates";
import { textFromAddress } from "@/lib/automations/import-source";
import { AutomationAccessError } from "@/lib/automations/service";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const IMPORTS_PER_WINDOW = 30;
const WINDOW_MS = 10 * 60_000;

async function context(): Promise<{ who: RunActor; shelf: Shelf }> {
    const user = await requirePermissionAny("automations.use");
    const base = { id: user.id, isAdmin: user.isAdmin };
    const who = (await access.mayUseAll(base)) ? base : { ...base, scoped: true };
    const orgId = await scopeOrgIdFor(who.id);
    return { who, shelf: { orgId, userId: orgId ? null : who.id } };
}

async function words(key: string): Promise<{ ok: false; error: string }> {
    const t = await getTranslations("automations");
    return { ok: false, error: t(key as Parameters<typeof t>[0]) };
}

async function guarded<T extends object>(
    run: () => Promise<Result<T>>
): Promise<Result<T>> {
    try {
        return await run();
    } catch (caught) {
        if (caught instanceof AutomationAccessError) return words(`errors.${caught.code}`);
        console.error("polaris: an automations transfer failed:", caught);
        return words("errors.generic");
    }
}

export async function exportAction(ids: unknown): Promise<Result<{ text: string }>> {
    const parsed = core.exportIdsSchema.safeParse(ids);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who } = await context();
        const file = await transfer.exportAutomations(who, parsed.data);
        return { ok: true, text: JSON.stringify(file, null, 2) };
    });
}

const source = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("text"),
        text: z.string().max(core.TRANSFER_LIMITS.characters)
    }),
    z.object({
        kind: z.literal("url"),
        url: z
            .string()
            .trim()
            .max(2000)
            .url()
            .refine((value) => /^https?:\/\//i.test(value))
    })
]);

/** Read a file from its text or its address, and say what importing it would do. */
export async function previewImportAction(
    input: unknown
): Promise<Result<{ text: string; preview: transfer.ImportPreview }>> {
    const parsed = source.safeParse(input);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who, shelf } = await context();
        if (!(await rateLimit(`automations:import:${who.id}`, IMPORTS_PER_WINDOW, WINDOW_MS)).ok)
            return words("transfer.tooMany");
        const text =
            parsed.data.kind === "text" ? parsed.data.text : await textFromAddress(parsed.data.url);
        if (text === null) return words("transfer.unreachable");
        const read = core.readAutomationFile(text);
        if (!read.ok) return words(`transfer.refused.${read.reason}`);
        return { ok: true, text, preview: await transfer.previewImport(who, shelf, read.file) };
    });
}

const importInput = z.object({
    text: z.string().max(core.TRANSFER_LIMITS.characters),
    secrets: z.record(z.string().uuid(), z.string().uuid()).default({})
});

export async function importAction(input: unknown): Promise<Result<transfer.Imported>> {
    const parsed = importInput.safeParse(input);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who, shelf } = await context();
        if (!(await rateLimit(`automations:import:${who.id}`, IMPORTS_PER_WINDOW, WINDOW_MS)).ok)
            return words("transfer.tooMany");
        const read = core.readAutomationFile(parsed.data.text);
        if (!read.ok) return words(`transfer.refused.${read.reason}`);
        const imported = await transfer.importAutomations(
            who,
            shelf,
            read.file,
            parsed.data.secrets
        );
        revalidatePath("/automations");
        return { ok: true, ...imported };
    });
}

export async function saveTemplateAction(
    input: unknown
): Promise<Result<{ linkPath: string | null }>> {
    const parsed = core.saveTemplateSchema.safeParse(input);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who, shelf } = await context();
        const saved = await templates.saveTemplate(who, shelf, parsed.data);
        return { ok: true, linkPath: saved.linkPath };
    });
}

export async function listTemplatesAction(): Promise<
    Result<{ templates: templates.TemplateRow[]; inOrg: boolean }>
> {
    return guarded(async () => {
        const { who, shelf } = await context();
        return {
            ok: true,
            templates: await templates.listTemplates(who, shelf),
            inOrg: shelf.orgId !== null
        };
    });
}

const templateId = z.string().uuid();

export async function templateFileAction(id: unknown): Promise<Result<{ text: string }>> {
    const parsed = templateId.safeParse(id);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who, shelf } = await context();
        return { ok: true, text: await templates.templateFile(who, shelf, parsed.data) };
    });
}

export async function deleteTemplateAction(id: unknown): Promise<Result> {
    const parsed = templateId.safeParse(id);
    if (!parsed.success) return words("errors.invalid");
    return guarded(async () => {
        const { who, shelf } = await context();
        await templates.deleteTemplate(who, shelf, parsed.data);
        return { ok: true };
    });
}
