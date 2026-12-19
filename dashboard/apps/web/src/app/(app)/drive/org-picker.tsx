"use client";

/**
 * Choosing the one organization a file is shared with.
 *
 * It lists nothing until somebody types, and then only what the search allows:
 * the organizations they are on, by part of the name or handle, and any other
 * only by its whole handle - see `lib/org-share-search`. So it is a search box,
 * never a directory, and the hint says what to type rather than showing a list.
 */

import { Input, cn } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { findShareOrgsAction } from "./sharing-actions";
import { Building2, Loader2, Search, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ORG_SHARE_SEARCH_MIN, type FoundOrg } from "@polaris/core";

/** How long the field sits still before it asks. */
const SEARCH_AFTER = 250;

export function OrgPicker({
    picked,
    onChange,
    exclude = [],
    disabled = false
}: {
    picked: FoundOrg | null;
    onChange: (org: FoundOrg | null) => void;
    /** Organizations that already hold the item, so they are not offered again. */
    exclude?: readonly string[];
    disabled?: boolean;
}) {
    const t = useTranslations("drive");
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<readonly FoundOrg[]>([]);
    const [searching, setSearching] = useState(false);
    // Answers can come back out of order; only the newest may win.
    const asked = useRef(0);

    useEffect(() => {
        const term = query.trim();
        const mine = ++asked.current;
        if (term.length < ORG_SHARE_SEARCH_MIN) {
            setResults([]);
            setSearching(false);
            return;
        }
        setSearching(true);
        const timer = setTimeout(async () => {
            // No answer is no results, never the last search's still on offer.
            const found = await findShareOrgsAction(term).catch(() => null);
            if (mine !== asked.current) return;
            setResults(found?.results ?? []);
            setSearching(false);
        }, SEARCH_AFTER);
        return () => clearTimeout(timer);
    }, [query]);

    if (picked) {
        return (
            <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-2 py-1.5 text-sm">
                <Building2 className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" title={picked.name}>
                    {picked.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">@{picked.slug}</span>
                <button
                    type="button"
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label={t("peopleShare.orgClear")}
                    onClick={() => onChange(null)}
                >
                    <X className="size-4" />
                </button>
            </div>
        );
    }

    const offered = results.filter((org) => !exclude.includes(org.id));
    const typed = query.trim().length >= ORG_SHARE_SEARCH_MIN;

    return (
        <div className="flex flex-col gap-1">
            <div className="relative">
                <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                    className="ps-8"
                    value={query}
                    disabled={disabled}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("peopleShare.orgSearch")}
                    aria-label={t("peopleShare.orgSearch")}
                />
                {searching && (
                    <Loader2 className="absolute end-2 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                )}
            </div>
            {!typed && <p className="text-xs text-muted-foreground">{t("peopleShare.orgHint")}</p>}
            {typed && !searching && offered.length === 0 && (
                <p className="text-xs text-muted-foreground">{t("peopleShare.orgNone")}</p>
            )}
            {offered.length > 0 && (
                <ul className="flex max-h-40 flex-col overflow-y-auto overscroll-contain rounded-md border border-border">
                    {offered.map((org) => (
                        <li key={org.id}>
                            <button
                                type="button"
                                className={cn(
                                    "flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-start text-sm",
                                    "hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                                )}
                                onClick={() => {
                                    onChange(org);
                                    setQuery("");
                                }}
                            >
                                <Building2 className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate" title={org.name}>
                                    {org.name}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    @{org.slug}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
