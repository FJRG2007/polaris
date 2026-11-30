/**
 * The menu in the languages a guest reads. A product or category keeps its
 * name and description as typed (the venue's own language) and, beside them,
 * the same in any of the languages tourists most often read here, stored as
 * `{ fr: { name, description } }`. A language with no name of its own falls
 * back to the typed name, one with no description to the typed description, so
 * a half-done translation still shows every dish.
 *
 * Pure: the editor, the spreadsheet import and the guest menu read it the same way.
 */

import { z } from "zod";

/** The languages a menu can be translated into, by their primary language subtag. */
export const MENU_LANGUAGES = ["en", "es", "fr", "de", "it", "pt"] as const;
export type MenuLanguage = (typeof MENU_LANGUAGES)[number];

export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 500;

const entry = z.object({
    name: z.string().trim().max(NAME_MAX).default(""),
    description: z.string().trim().max(DESCRIPTION_MAX).default("")
});
export type Translation = z.infer<typeof entry>;

/** At most one entry per language; an entry with nothing typed is dropped rather than stored. */
export const translationsSchema = z
    .record(z.enum(MENU_LANGUAGES), entry)
    .transform((all) => {
        const out: Partial<Record<MenuLanguage, Translation>> = {};
        for (const language of MENU_LANGUAGES) {
            const one = all[language];
            if (one && (one.name !== "" || one.description !== "")) out[language] = { name: one.name, description: one.description };
        }
        return out;
    });
export type MenuTranslations = Partial<Record<MenuLanguage, Translation>>;

/** A stored translations column, read total: anything unreadable is no translations. */
export function readTranslations(raw: unknown): MenuTranslations {
    if (raw === null || raw === undefined || typeof raw !== "object") return {};
    const parsed = translationsSchema.safeParse(raw);
    return parsed.success ? parsed.data : {};
}

export function isMenuLanguage(value: unknown): value is MenuLanguage {
    return typeof value === "string" && (MENU_LANGUAGES as readonly string[]).includes(value);
}

/** "fr-CH", "FR", "fr_FR" -> "fr"; null for a language the menu is never translated into. */
export function menuLanguageOf(tag: string | null | undefined): MenuLanguage | null {
    const primary = (tag ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
    return isMenuLanguage(primary) ? primary : null;
}

/** The language the menu was typed in, guessed from the venue's country; null when it cannot be told. */
export function baseLanguageFor(country: string | null | undefined): MenuLanguage | null {
    const code = (country ?? "").trim().toUpperCase().split("-")[0] ?? "";
    const by: Readonly<Record<string, MenuLanguage>> = {
        ES: "es", MX: "es", AR: "es", CO: "es", CL: "es", PE: "es", UY: "es",
        GB: "en", IE: "en", US: "en", CA: "en", AU: "en", NZ: "en",
        FR: "fr", BE: "fr", LU: "fr", DE: "de", AT: "de", CH: "de", IT: "it", PT: "pt", BR: "pt"
    };
    return by[code] ?? null;
}

/** The text of one item in `language`, falling back field by field to what was typed; null is the typed text. */
export function localized(
    base: { readonly name: string; readonly description?: string },
    translations: MenuTranslations | null | undefined,
    language: MenuLanguage | null
): { name: string; description: string } {
    const own = language ? translations?.[language] : undefined;
    return { name: own?.name || base.name, description: own?.description || (base.description ?? "") };
}

/** Every language some item of the menu is translated into, in the menu's fixed order. */
export function languagesIn(items: ReadonlyArray<{ readonly translations?: MenuTranslations | null }>): MenuLanguage[] {
    const seen = new Set<MenuLanguage>();
    for (const item of items) for (const key of Object.keys(item.translations ?? {})) if (isMenuLanguage(key)) seen.add(key);
    return MENU_LANGUAGES.filter((l) => seen.has(l));
}

/**
 * The language a guest reads the menu in: the first of theirs, most wanted
 * first, that the menu is in (a translation, or the language it was typed in).
 * Null: none of theirs, so the menu shows as typed.
 */
export function pickLanguage(wanted: readonly string[], available: readonly MenuLanguage[]): MenuLanguage | null {
    for (const tag of wanted) {
        const language = menuLanguageOf(tag);
        if (language && available.includes(language)) return language;
    }
    return null;
}

/** Spreadsheet columns: `name_fr`, `description_fr` (also `nombre_fr`, `descripcion_fr`, any case or spacing). */
export function translationColumn(headerKey: string): { language: MenuLanguage; field: "name" | "description" } | null {
    const match = /^(name|nombre|description|descripcion)(?:[\s_-]+\(?|\()([a-z]{2})\)?$/.exec(headerKey.trim().toLowerCase());
    if (!match?.[1] || !match[2] || !isMenuLanguage(match[2])) return null;
    return { language: match[2], field: match[1] === "name" || match[1] === "nombre" ? "name" : "description" };
}

/** Whether two sets of translations say the same. */
export function sameTranslations(a: MenuTranslations | null | undefined, b: MenuTranslations | null | undefined): boolean {
    return MENU_LANGUAGES.every((l) => (a?.[l]?.name ?? "") === (b?.[l]?.name ?? "") && (a?.[l]?.description ?? "") === (b?.[l]?.description ?? ""));
}

/**
 * What a spreadsheet's translations make of a product's: each text the file has
 * replaces that one, and an empty cell or a missing column keeps what is there,
 * so importing a file with only the French names never wipes the German menu.
 */
export function mergeTranslations(own: MenuTranslations | null | undefined, incoming: MenuTranslations | null | undefined): MenuTranslations {
    const out: MenuTranslations = {};
    for (const language of MENU_LANGUAGES) {
        const before = own?.[language];
        const next = incoming?.[language];
        const name = next?.name || before?.name || "";
        const description = next?.description || before?.description || "";
        if (name || description) out[language] = { name, description };
    }
    return out;
}

/** A row's translation cells; nothing when the file has no such column or every cell is empty. */
export function translationsOf(
    row: readonly string[],
    columns: ReadonlyArray<{ i: number; language: MenuLanguage; field: "name" | "description" }>
): { translations?: MenuTranslations } {
    const out: Partial<Record<MenuLanguage, { name: string; description: string }>> = {};
    for (const c of columns) {
        const text = (row[c.i] ?? "").trim().slice(0, c.field === "name" ? NAME_MAX : DESCRIPTION_MAX);
        if (!text) continue;
        const entry = (out[c.language] ??= { name: "", description: "" });
        entry[c.field] = text;
    }
    return Object.keys(out).length > 0 ? { translations: out } : {};
}
