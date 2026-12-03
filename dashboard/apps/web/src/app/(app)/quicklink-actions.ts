"use server";

/**
 * Quicklinks, as the launcher and the Comet settings section read and change
 * them. Every answer is the whole list again, so the caller replaces what it
 * holds instead of patching it.
 */

import { z } from "zod";
import type * as core from "@polaris/core";
import { requireUser } from "@/lib/session";
import * as quicklinks from "@/lib/search/quicklinks";
import { readerWords } from "@/lib/i18n/reader-words";

export type QuicklinksResult = { quicklinks: core.Quicklink[] } | { error: string };

export type QuicklinkImportResult =
    | { quicklinks: core.Quicklink[]; added: number; skipped: number; rejected: number }
    | { error: string };

async function actor() {
    const user = await requireUser();
    return { id: user.id, isAdmin: user.isAdmin };
}

async function refusal(caught: unknown): Promise<{ error: string }> {
    const t = await readerWords("components");
    if (caught instanceof quicklinks.QuicklinkRefusal) return { error: t(`search.quicklinks.errors.${caught.reason}`) };
    if (caught instanceof z.ZodError) {
        const field = caught.issues[0]?.path[0];
        if (field === "alias") return { error: t("search.items.errors.alias") };
        if (field === "link") return { error: t("search.quicklinks.errors.link") };
        return { error: t("search.quicklinks.errors.invalid") };
    }
    console.error(caught);
    return { error: t("search.quicklinks.errors.failed") };
}

export async function listQuicklinksAction(): Promise<{ quicklinks: core.Quicklink[]; orgs: { id: string; name: string }[] }> {
    const who = await actor();
    try {
        const [list, orgs] = await Promise.all([quicklinks.listQuicklinks(who), quicklinks.quicklinkOrgs(who)]);
        return { quicklinks: list, orgs };
    } catch (caught) {
        console.error(caught);
        return { quicklinks: [], orgs: [] };
    }
}

export async function saveQuicklinkAction(input: unknown): Promise<QuicklinksResult> {
    const who = await actor();
    try {
        return { quicklinks: await quicklinks.saveQuicklink(who, input) };
    } catch (caught) {
        return refusal(caught);
    }
}

export async function deleteQuicklinkAction(input: unknown): Promise<QuicklinksResult> {
    const id = z.object({ id: z.string().uuid() }).safeParse(input);
    if (!id.success) return refusal(new quicklinks.QuicklinkRefusal("notFound"));
    const who = await actor();
    try {
        return { quicklinks: await quicklinks.deleteQuicklink(who, id.data.id) };
    } catch (caught) {
        return refusal(caught);
    }
}

const importSchema = z.object({ entries: z.unknown(), orgId: z.string().uuid().nullable() });

export async function importQuicklinksAction(input: unknown): Promise<QuicklinkImportResult> {
    const parsed = importSchema.safeParse(input);
    if (!parsed.success) return refusal(null);
    const who = await actor();
    try {
        const result = await quicklinks.importQuicklinks(who, parsed.data.entries, parsed.data.orgId);
        if (!result) {
            const t = await readerWords("components");
            return { error: t("search.quicklinks.errors.file") };
        }
        return result;
    } catch (caught) {
        return refusal(caught);
    }
}
