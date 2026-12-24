"use client";

/**
 * The picker for the language Polaris itself is read in, as every surface shows
 * it: the dashboard's account and display settings, and the public site.
 *
 * Each language is listed in its own name from the one registry (`LOCALE_INFO`),
 * so somebody who cannot read the current language can still find theirs, and
 * the ones not fully translated yet are marked when the caller says how.
 */

import { useMemo } from "react";
import { isCompleteLocale, LOCALE_INFO, LOCALES, type Locale } from "@polaris/core";
import { LanguageSelect, type LanguageChoice, type LanguageSelectProps } from "./language-select";

/**
 * The deployment's languages as a picker lists them. `partial` is the reader's
 * word for "partially translated", left out where every listed language is
 * complete for what is being read (the site translates its own pages).
 */
export function localeChoices(
    partial?: string,
    locales: readonly Locale[] = LOCALES
): LanguageChoice[] {
    return locales.map((locale) => ({
        value: locale,
        tag: locale,
        label: LOCALE_INFO[locale].name,
        ...(partial && !isCompleteLocale(locale) ? { note: partial } : {})
    }));
}

export type LocaleSelectProps = Omit<LanguageSelectProps, "languages" | "readerLocale"> & {
    /** The languages offered; every locale Polaris has catalogs for when left out. */
    locales?: readonly Locale[];
    /** The reader's word for "partially translated"; no row is marked without it. */
    partialText?: string;
    /** The language the page is read in; the chosen one when left out. */
    readerLocale?: string;
};

export function LocaleSelect({ locales, partialText, readerLocale, ...props }: LocaleSelectProps) {
    const languages = useMemo(() => localeChoices(partialText, locales), [partialText, locales]);
    return (
        <LanguageSelect
            {...props}
            languages={languages}
            readerLocale={readerLocale ?? props.value}
        />
    );
}
