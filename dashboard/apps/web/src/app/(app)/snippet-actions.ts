"use server";

/**
 * Snippets, as the launcher and the Comet settings section read and change
 * them. Every answer is the whole list again, so the caller replaces what it
 * holds instead of patching it.
 */

import { z } from "zod";
import type * as core from "@polaris/core";
import { requireUser } from "@/lib/session";
import * as snippets from "@/lib/search/launcher-snippets";
import { listAdministeredOrgs } from "@/lib/orgs/org-service";
import { readerWords } from "@/lib/i18n/reader-words";

export type SnippetsResult = { snippets: core.LauncherSnippet[] } | { error: string };

export type SnippetImportResult =
    | { snippets: core.LauncherSnippet[]; added: number; skipped: number; rejected: number }
    | { error: string };

async function actor() {
    const user = await requireUser();
    return { id: user.id, isAdmin: user.isAdmin };
}

async function refusal(caught: unknown): Promise<{ error: string }> {
    const t = await readerWords("components");
    if (caught instanceof snippets.SnippetRefusal) return { error: t(`search.snippets.errors.${caught.reason}`) };
    if (caught instanceof z.ZodError) {
        const field = caught.issues[0]?.path[0];
        if (field === "keyword") return { error: t("search.snippets.errors.keyword") };
        if (field === "text") return { error: t("search.snippets.errors.text") };
        return { error: t("search.snippets.errors.invalid") };
    }
    console.error(caught);
    return { error: t("search.snippets.errors.failed") };
}

export async function listSnippetsAction(): Promise<{ snippets: core.LauncherSnippet[]; orgs: { id: string; name: string }[] }> {
    const who = await actor();
    try {
        const [list, orgs] = await Promise.all([snippets.listSnippets(who), listAdministeredOrgs(who)]);
        return { snippets: list, orgs };
    } catch (caught) {
        console.error(caught);
        return { snippets: [], orgs: [] };
    }
}

export async function saveSnippetAction(input: unknown): Promise<SnippetsResult> {
    const who = await actor();
    try {
        return { snippets: await snippets.saveSnippet(who, input) };
    } catch (caught) {
        return refusal(caught);
    }
}

export async function deleteSnippetAction(input: unknown): Promise<SnippetsResult> {
    const id = z.object({ id: z.string().uuid() }).safeParse(input);
    if (!id.success) return refusal(new snippets.SnippetRefusal("notFound"));
    const who = await actor();
    try {
        return { snippets: await snippets.deleteSnippet(who, id.data.id) };
    } catch (caught) {
        return refusal(caught);
    }
}

const importSchema = z.object({ entries: z.unknown(), orgId: z.string().uuid().nullable() });

export async function importSnippetsAction(input: unknown): Promise<SnippetImportResult> {
    const parsed = importSchema.safeParse(input);
    if (!parsed.success) return refusal(null);
    const who = await actor();
    try {
        const result = await snippets.importSnippets(who, parsed.data.entries, parsed.data.orgId);
        if (!result) {
            const t = await readerWords("components");
            return { error: t("search.snippets.errors.file") };
        }
        return result;
    } catch (caught) {
        return refusal(caught);
    }
}
