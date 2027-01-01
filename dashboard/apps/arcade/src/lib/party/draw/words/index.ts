/**
 * A word is carried as a reference, so each reader sees it in their own
 * language: `animals.cat` for a built-in one, `=` and the text for a host's own.
 */

import { en } from "./en";
import { es } from "./es";

export const WORD_LANGUAGES = ["en", "es"] as const;
export type WordLanguage = (typeof WORD_LANGUAGES)[number];
export type WordCategory = keyof typeof en;

const LISTS: Record<WordLanguage, Record<string, Record<string, string>>> = { en, es };

export const wordLanguage = (locale: string): WordLanguage =>
    locale.startsWith("es") ? "es" : "en";

export const BUILT_IN_WORDS: readonly string[] = Object.entries(en).flatMap(([category, words]) =>
    Object.keys(words).map((key) => `${category}.${key}`)
);

export const customWord = (text: string): string => `=${text}`;

export function wordText(ref: string, language: WordLanguage): string {
    if (ref.startsWith("=")) return ref.slice(1);
    const [category = "", key = ""] = ref.split(".");
    return LISTS[language][category]?.[key] ?? key;
}

/** The category of a built-in word; a host's own has none. */
export const wordCategory = (ref: string): WordCategory | null =>
    ref.startsWith("=") ? null : (ref.split(".")[0] as WordCategory);
