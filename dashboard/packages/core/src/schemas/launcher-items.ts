/**
 * What somebody makes of a launcher row: a favorite pinned on top of an empty
 * search, an alias that finds it before anything else, a desktop hotkey that
 * opens it from anywhere. Stored per account, keyed by where the row opens, and
 * read by every surface the launcher has.
 */

import { z } from "zod";
import { normalizeBinding } from "../key-binding.js";
import { internalPath } from "./search.js";

/** Long enough for "standup-notes", short enough to still be typed instead of the name. */
export const LAUNCHER_ALIAS_MAX = 24;
/** Favorites one account keeps; past it the empty search is no longer a glance. */
export const MAX_LAUNCHER_FAVORITES = 30;

/**
 * An alias as it is stored and matched: trimmed, lowercase, spaces as dashes.
 * The browser and the server both run it, so "Stand Up" typed in the field
 * finds the alias saved as "stand-up".
 */
export function normalizeLauncherAlias(raw: string): string {
    return raw.trim().toLowerCase().replace(/\s+/g, "-");
}

export const launcherAliasSchema = z
    .string()
    .transform(normalizeLauncherAlias)
    .pipe(
        z
            .string()
            .min(1)
            .max(LAUNCHER_ALIAS_MAX)
            .regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u, "Use letters, numbers, dots or dashes")
    );

/** A desktop accelerator in the launcher's notation, or null to clear it. */
export const launcherHotkeySchema = z
    .string()
    .trim()
    .max(60)
    .transform((value, context) => {
        const binding = normalizeBinding(value);
        if (!binding) {
            context.addIssue({ code: "custom", message: "Not a key combination" });
            return z.NEVER;
        }
        return binding;
    });

/** One change to a row: anything left out stays as it is; null clears it. */
export const launcherItemPatchSchema = z.object({
    href: internalPath,
    label: z.string().trim().min(1).max(200),
    favorite: z.boolean().optional(),
    alias: launcherAliasSchema.nullable().optional(),
    hotkey: launcherHotkeySchema.nullable().optional()
});

export type LauncherItemPatch = z.input<typeof launcherItemPatchSchema>;

export const launcherFavoriteOrderSchema = z.object({
    hrefs: z.array(internalPath).max(MAX_LAUNCHER_FAVORITES)
});

export interface LauncherItem {
    readonly href: string;
    readonly label: string;
    readonly favorite: boolean;
    readonly position: number;
    readonly alias: string | null;
    readonly hotkey: string | null;
}

/** The favorites, in the order they were arranged. */
export function launcherFavorites(items: readonly LauncherItem[]): LauncherItem[] {
    return items.filter((item) => item.favorite).sort((a, b) => a.position - b.position);
}

/**
 * The rows an alias names, for a term typed in the field: an exact alias
 * first, then the aliases it starts. Raycast puts an alias match above any
 * ranking, which is the point of having one.
 */
export function launcherAliasMatches(items: readonly LauncherItem[], term: string): LauncherItem[] {
    const typed = normalizeLauncherAlias(term);
    if (!typed) return [];
    const named = items.filter((item) => item.alias);
    const exact = named.filter((item) => item.alias === typed);
    const starts = named.filter((item) => item.alias !== typed && item.alias!.startsWith(typed));
    return [...exact, ...starts.sort((a, b) => a.alias!.length - b.alias!.length)];
}
