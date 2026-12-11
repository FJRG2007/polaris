"use server";

/**
 * Favorites, aliases and hotkeys of the launcher, as the palette and the Comet
 * settings section read and write them. Every answer is the whole list again,
 * so the caller replaces what it holds instead of patching it.
 */

import * as core from "@polaris/core";
import { requireUser } from "@/lib/session";
import * as items from "@/lib/search/launcher-items";
import { readerWords } from "@/lib/i18n/reader-words";

export type LauncherItemsResult = { items: core.LauncherItem[] } | { error: string };

export async function listLauncherItemsAction(): Promise<{ items: core.LauncherItem[] }> {
    const user = await requireUser();
    try {
        return { items: await items.listLauncherItems(user.id) };
    } catch (caught) {
        console.error(caught);
        return { items: [] };
    }
}

async function refusal(caught: unknown): Promise<{ error: string }> {
    const t = await readerWords("components");
    if (caught instanceof items.LauncherItemRefusal) return { error: t(`search.items.errors.${caught.reason}`) };
    console.error(caught);
    return { error: t("search.items.errors.failed") };
}

export async function saveLauncherItemAction(input: unknown): Promise<LauncherItemsResult> {
    const parsed = core.launcherItemPatchSchema.safeParse(input);
    if (!parsed.success) {
        const t = await readerWords("components");
        const field = parsed.error.issues[0]?.path[0];
        return {
            error: t(
                field === "alias"
                    ? "search.items.errors.alias"
                    : field === "hotkey"
                      ? "search.items.errors.hotkey"
                      : "search.items.errors.failed"
            )
        };
    }
    const user = await requireUser();
    try {
        return { items: await items.saveLauncherItem(user.id, parsed.data) };
    } catch (caught) {
        return refusal(caught);
    }
}

export async function orderLauncherFavoritesAction(input: unknown): Promise<LauncherItemsResult> {
    const parsed = core.launcherFavoriteOrderSchema.safeParse(input);
    if (!parsed.success) return refusal(null);
    const user = await requireUser();
    try {
        return { items: await items.orderLauncherFavorites(user.id, parsed.data.hrefs) };
    } catch (caught) {
        return refusal(caught);
    }
}

export async function resetLauncherRankingAction(input: unknown): Promise<{ ok: boolean }> {
    const parsed = core.internalPath.safeParse((input as { href?: unknown } | null)?.href);
    if (!parsed.success) return { ok: false };
    const user = await requireUser();
    try {
        await items.resetLauncherRanking(user.id, parsed.data);
        return { ok: true };
    } catch (caught) {
        console.error(caught);
        return { ok: false };
    }
}
