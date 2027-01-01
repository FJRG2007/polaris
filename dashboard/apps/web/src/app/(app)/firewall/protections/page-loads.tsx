"use client";

/**
 * What a scope's pages load from other sites: the scripts they run and who they talk to.
 * Something that appeared after the site's first day is marked until somebody says it
 * belongs there.
 */

import type { WafScopeType } from "@polaris/core";
import type { PageLoadRow } from "@/lib/page-loads";
import { useCallback, useEffect, useState } from "react";
import type { SearchField } from "@polaris/core/search-text";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, settingType, Skeleton } from "@polaris/ui";
import { acceptPageLoadsAction, getPageLoadsAction } from "../page-load-actions";
import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";

const FIELDS: readonly SearchField<PageLoadRow>[] = [
    { text: (row) => row.url },
    { text: (row) => row.host },
    { text: (row) => row.service }
];
const FIRST_SHOWN = 20;

export function PageLoads({ scopeType, scopeId }: { scopeType: WafScopeType; scopeId: string }) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const [rows, setRows] = useState<PageLoadRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [all, setAll] = useState(false);
    const filter = useListFilter(rows ?? [], FIELDS);

    const load = useCallback(
        () =>
            getPageLoadsAction({ scopeType, scopeId })
                .catch(() => ({ rows: undefined, error: t("errors.load") }))
                .then((answer) => {
                    if (answer.rows) setRows(answer.rows);
                    setError(answer.error ?? null);
                }),
        [scopeType, scopeId, t]
    );
    useEffect(() => void load(), [load]);

    const accept = async (ids: string[] | null) => {
        const before = rows;
        setRows((current) =>
            (current ?? []).map((row) =>
                ids === null || ids.includes(row.id) ? { ...row, isNew: false } : row
            )
        );
        const answer = await acceptPageLoadsAction({ scopeType, scopeId, ids }).catch(() => ({
            error: t("errors.save")
        }));
        if (!answer.error) return;
        setRows(before);
        setError(answer.error);
    };

    if (error && !rows) return <p className="text-sm text-danger">{error}</p>;
    if (!rows) return <Skeleton className="h-24 w-full" />;
    if (rows.length === 0) return <p className={settingType.hint}>{t("pageLoads.empty")}</p>;

    const shown = all ? filter.shown : filter.shown.slice(0, FIRST_SHOWN);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_14rem]">
                    <ListFilter
                        value={filter.query}
                        onChange={filter.setQuery}
                        label={t("pageLoads.search")}
                    />
                </div>
                {rows.some((row) => row.isNew) ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void accept(null)}
                    >
                        {t("pageLoads.acceptAll")}
                    </Button>
                ) : null}
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {shown.length === 0 ? (
                <ListFilterEmpty
                    query={filter.term}
                    className="break-words py-4 text-center text-sm text-muted-foreground"
                />
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                    {shown.map((row) => (
                        <li key={row.id} className="flex items-center gap-3 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="min-w-0 truncate text-sm" title={row.url}>
                                        {row.url}
                                    </span>
                                    {row.isNew ? (
                                        <Badge variant="warning">{t("pageLoads.new")}</Badge>
                                    ) : null}
                                </div>
                                <p
                                    className="truncate text-xs text-muted-foreground"
                                    title={`${row.service} - ${row.host}${row.page}`}
                                >
                                    {[
                                        t(`pageLoads.kinds.${row.kind}`),
                                        `${row.host}${row.page}`,
                                        t("pageLoads.since", {
                                            date: format.date(row.firstSeenAt)
                                        })
                                    ].join(" - ")}
                                </p>
                            </div>
                            {row.isNew ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="shrink-0"
                                    onClick={() => void accept([row.id])}
                                >
                                    {t("pageLoads.accept")}
                                </Button>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {filter.shown.length > shown.length ? (
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="self-center"
                    onClick={() => setAll(true)}
                >
                    {t("pageLoads.showAll", { count: filter.shown.length })}
                </Button>
            ) : null}
        </div>
    );
}
