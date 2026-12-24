"use client";

/**
 * A search over a list the screen already holds in full.
 *
 * The account lists that are not paged - organizations, blocked people, privacy
 * lists - arrive whole with the page, so narrowing them is instant and asks the
 * server nothing. Paged lists (friends, activity) search on the server instead,
 * because the row somebody is looking for may not be loaded yet.
 *
 * Ranked with the same matcher every other search here uses, and the box only
 * appears once a list is long enough to need it.
 */

import { Input } from "@polaris/ui";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Below this many rows the whole list fits on screen and a search box is clutter. */
export const LIST_FILTER_FROM = 6;

export function useListFilter<T>(items: readonly T[], fields: readonly SearchField<T>[]) {
    const [query, setQuery] = useState("");
    const term = query.trim();
    const shown = useMemo(
        () => (term ? searchItems(items, term, fields) : items),
        [items, term, fields]
    );
    return {
        query,
        setQuery,
        term,
        shown,
        offered: items.length >= LIST_FILTER_FROM || term !== ""
    };
}

export function ListFilter({
    value,
    onChange,
    label
}: {
    value: string;
    onChange: (value: string) => void;
    /** What is being searched, for a screen reader; the placeholder otherwise. */
    label?: string;
}) {
    const t = useTranslations("common");
    return (
        <div className="relative min-w-0">
            <Search
                aria-hidden
                className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
                type="search"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                maxLength={100}
                placeholder={t("listFilter.search")}
                aria-label={label ?? t("listFilter.search")}
                className="ps-7"
            />
        </div>
    );
}

/** What an empty search says. */
export function ListFilterEmpty({ query, className }: { query: string; className?: string }) {
    const t = useTranslations("common");
    return <p className={className}>{t("listFilter.noMatch", { query })}</p>;
}
