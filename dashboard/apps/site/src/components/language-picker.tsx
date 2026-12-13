"use client";

/**
 * The site's language, in the same picker the dashboard uses: each language in
 * its own name with its flag, found by its own name, its English name or its
 * code. Choosing one opens the page being read in that language, not the home
 * page, and is remembered so the browser's own language is not applied over it
 * again.
 */

import { LocaleSelect } from "@polaris/ui";
import { LOCALES, type Locale } from "@polaris/core";
import { usePathname, useRouter } from "next/navigation";
import { pathInLocale } from "@/lib/locale-path";
import { SITE_LOCALES, type SiteLocale } from "@/data/builders";
import { LOCALE_CHOICE_KEY } from "@/lib/locale-detect";

/** Polaris's locale for each of the site's (`en` -> `en-US`), so both list a language alike. */
const LOCALE_OF = new Map<SiteLocale, Locale>(
    SITE_LOCALES.flatMap((site) => {
        const locale = LOCALES.find((tag) => tag.split("-")[0] === site);
        return locale ? [[site, locale] as const] : [];
    })
);
const SITE_OF = new Map([...LOCALE_OF].map(([site, locale]) => [locale, site] as const));
const OFFERED: readonly Locale[] = [...LOCALE_OF.values()];

export function LanguagePicker({
    locale,
    label,
    search,
    empty
}: {
    locale: SiteLocale;
    label: string;
    search: string;
    empty: string;
}) {
    const path = usePathname() ?? "/";
    const router = useRouter();
    return (
        <LocaleSelect
            value={LOCALE_OF.get(locale) ?? locale}
            onValueChange={(value) => {
                const next = SITE_OF.get(value as Locale);
                if (!next || next === locale) return;
                // A language picked by hand is the one kept: no page detects
                // another after this (`lib/locale-detect`).
                try {
                    localStorage.setItem(LOCALE_CHOICE_KEY, next);
                } catch {
                    // No storage: the choice holds for this visit only.
                }
                router.push(pathInLocale(path, next, SITE_LOCALES));
            }}
            locales={OFFERED}
            searchPlaceholder={search}
            emptyText={empty}
            aria-label={label}
            className="w-auto max-w-[11rem] shrink-0"
        />
    );
}
