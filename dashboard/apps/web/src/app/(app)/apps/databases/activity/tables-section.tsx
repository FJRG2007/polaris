"use client";

/**
 * Where the room goes and what each table is asked: size split into table,
 * indexes and out-of-line storage, the reads and writes it has seen, how often a
 * scan used an index, how much of it memory served, and when it was last cleaned.
 *
 * One read of the catalog, bounded to the biggest hundred, drawn from the last
 * answer straight away. Sorting and filtering happen here over those rows, so
 * changing either costs nothing.
 */

import * as fmt from "./format";
import { useRegion } from "./use-region";
import { formatBytes } from "@polaris/core";
import { useDataSource } from "../data-source";
import { useMemo, useState, type ReactNode } from "react";
import { grouped } from "@/app/(app)/apps/firewall/grouped";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Card, CardBody, Input, Select, Switch } from "@polaris/ui";
import type { IndexRow, TableRow, TablesReport } from "@/lib/data/analytics/types";

/** The tables change over hours; a minute and a half keeps the screen honest. */
const POLL_MS = 90_000;

const SORTS = ["size", "reads", "writes", "dead", "seqScans"] as const;
type Sort = (typeof SORTS)[number];

const reads = (row: TableRow): number => row.rowsSeqRead + row.rowsIdxFetched;
const writes = (row: TableRow): number => row.inserted + row.updated + row.deleted;

const ORDER: Record<Sort, (row: TableRow) => number> = {
    size: (row) => row.totalBytes,
    reads,
    writes,
    dead: (row) => row.dead ?? 0,
    seqScans: (row) => row.seqScans
};

export function TablesSection() {
    const t = useTranslations("databases");
    const source = useDataSource();
    const region = useRegion<TablesReport>(
        `${source.key}:tables`,
        async () => {
            const answer = await source.activityTables();
            return { value: answer.tables, error: answer.error };
        },
        POLL_MS
    );
    const [sort, setSort] = useState<Sort>("size");
    const [query, setQuery] = useState("");
    const report = region.value;

    const rows = useMemo(() => {
        if (!report) return [];
        const needle = query.trim().toLowerCase();
        const kept = needle
            ? report.tables.filter((row) => `${row.schema}.${row.name}`.toLowerCase().includes(needle))
            : [...report.tables];
        return kept.sort((a, b) => ORDER[sort](b) - ORDER[sort](a));
    }, [report, sort, query]);

    return (
        <>
            <Card>
                <CardBody className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="me-auto min-w-0">
                            <h3 className="truncate text-sm font-medium">{t("activity.tables.title")}</h3>
                            <p className="text-xs text-muted-foreground">
                                {report
                                    ? t("activity.tables.total", { size: formatBytes(report.databaseBytes) })
                                    : t("activity.tables.note")}
                            </p>
                        </div>
                        <Input
                            className="w-44"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={t("activity.tables.find")}
                            aria-label={t("activity.tables.find")}
                        />
                        <Select
                            className="w-44"
                            value={sort}
                            onValueChange={(value) => setSort(value as Sort)}
                            aria-label={t("activity.tables.sortBy")}
                            options={SORTS.map((key) => ({
                                value: key,
                                label: t(`activity.tables.sorts.${key}`)
                            }))}
                        />
                    </div>
                    {region.error && !report ? (
                        <p role="alert" className="text-sm text-danger">
                            {region.error}
                        </p>
                    ) : report === null ? (
                        <RowsSkeleton />
                    ) : rows.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                            {query ? t("activity.tables.noMatch") : t("activity.tables.empty")}
                        </p>
                    ) : (
                        <TableGrid rows={rows} />
                    )}
                    {report ? (
                        <p className="text-xs text-muted-foreground">
                            {t("activity.tables.since")}
                            {report.truncated ? ` ${t("activity.tables.truncated")}` : ""}
                        </p>
                    ) : null}
                </CardBody>
            </Card>
            <IndexesCard report={report} />
        </>
    );
}

function TableGrid({ rows }: { rows: TableRow[] }) {
    const t = useTranslations("databases");
    const head = [
        t("activity.tables.cols.size"),
        t("activity.tables.cols.heap"),
        t("activity.tables.cols.indexes"),
        t("activity.tables.cols.toast"),
        t("activity.tables.cols.rows"),
        t("activity.tables.cols.dead"),
        t("activity.tables.cols.seq"),
        t("activity.tables.cols.idx"),
        t("activity.tables.cols.reads"),
        t("activity.tables.cols.inserted"),
        t("activity.tables.cols.updated"),
        t("activity.tables.cols.deleted"),
        t("activity.tables.cols.hot"),
        t("activity.tables.cols.hit"),
        t("activity.tables.cols.vacuum"),
        t("activity.tables.cols.analyze")
    ];
    return (
        <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
                <thead className="bg-surface text-start text-xs text-muted-foreground">
                    <tr>
                        <th className="sticky start-0 z-10 bg-surface px-3 py-2 text-start font-medium">
                            {t("activity.tables.cols.table")}
                        </th>
                        {head.map((label) => (
                            <th key={label} className="whitespace-nowrap px-3 py-2 text-end font-medium">
                                {label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={`${row.schema}.${row.name}`} className="border-t border-border">
                            <td className="sticky start-0 z-10 max-w-64 bg-background px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span
                                        className="min-w-0 truncate font-mono text-xs"
                                        title={`${row.schema}.${row.name}`}
                                    >
                                        {row.schema === "public" ? row.name : `${row.schema}.${row.name}`}
                                    </span>
                                    <Attention row={row} />
                                </div>
                            </td>
                            <Cell>{formatBytes(row.totalBytes)}</Cell>
                            <Cell>{formatBytes(row.heapBytes)}</Cell>
                            <Cell>{formatBytes(row.indexBytes)}</Cell>
                            <Cell>{formatBytes(row.toastBytes)}</Cell>
                            <Cell>{row.rows === null ? fmt.dash : grouped(row.rows)}</Cell>
                            <Cell>{row.dead === null ? fmt.dash : grouped(row.dead)}</Cell>
                            <Cell>{grouped(row.seqScans)}</Cell>
                            <Cell>
                                {grouped(row.idxScans)}
                                {row.idxShare === null ? "" : ` (${fmt.percent(row.idxShare)})`}
                            </Cell>
                            <Cell>{grouped(reads(row))}</Cell>
                            <Cell>{grouped(row.inserted)}</Cell>
                            <Cell>{grouped(row.updated)}</Cell>
                            <Cell>{grouped(row.deleted)}</Cell>
                            <Cell>{grouped(row.hotUpdated)}</Cell>
                            <Cell>{fmt.percent(row.heapHit)}</Cell>
                            <Cell>{fmt.stamp(fmt.newest(row.lastVacuum, row.lastAutovacuum))}</Cell>
                            <Cell>{fmt.stamp(fmt.newest(row.lastAnalyze, row.lastAutoanalyze))}</Cell>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const Cell = ({ children }: { children: ReactNode }) => (
    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">{children}</td>
);

/** Why a table is flagged, in words, on the flag itself. */
function Attention({ row }: { row: TableRow }) {
    const t = useTranslations("databases");
    if (row.attention === "none") return null;
    const why = row.reasons.map((reason) => t(`activity.tables.why.${reason}`)).join(" ");
    return (
        <Badge variant={row.attention === "high" ? "danger" : "warning"} title={why}>
            {t(`activity.tables.attention.${row.attention}`)}
        </Badge>
    );
}

function IndexesCard({ report }: { report: TablesReport | null }) {
    const t = useTranslations("databases");
    const [unusedOnly, setUnusedOnly] = useState(false);
    const all: IndexRow[] = report?.indexes ?? [];
    const unused = all.filter((index) => index.unused);
    const shown = unusedOnly ? unused : all;
    if (report && all.length === 0) return null;
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="me-auto min-w-0">
                        <h3 className="truncate text-sm font-medium">{t("activity.indexes.title")}</h3>
                        <p className="text-xs text-muted-foreground">
                            {report
                                ? t("activity.indexes.summary", {
                                      unused: unused.length,
                                      size: formatBytes(unused.reduce((sum, index) => sum + index.bytes, 0))
                                  })
                                : t("activity.indexes.note")}
                        </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs">
                        <Switch checked={unusedOnly} onChange={setUnusedOnly} />
                        {t("activity.indexes.unusedOnly")}
                    </label>
                </div>
                {report === null ? (
                    <RowsSkeleton />
                ) : shown.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("activity.indexes.noneUnused")}</p>
                ) : (
                    <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-sm">
                            <thead className="bg-surface text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 text-start font-medium">{t("activity.indexes.cols.index")}</th>
                                    <th className="px-3 py-2 text-start font-medium">{t("activity.indexes.cols.table")}</th>
                                    <th className="px-3 py-2 text-end font-medium">{t("activity.indexes.cols.size")}</th>
                                    <th className="px-3 py-2 text-end font-medium">{t("activity.indexes.cols.scans")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map((index) => (
                                    <tr key={`${index.schema}.${index.name}`} className="border-t border-border">
                                        <td className="max-w-72 px-3 py-2">
                                            <div className="flex min-w-0 items-center gap-2">
                                                <span className="min-w-0 truncate font-mono text-xs" title={index.name}>
                                                    {index.name}
                                                </span>
                                                {index.primary ? (
                                                    <Badge>{t("activity.indexes.primary")}</Badge>
                                                ) : index.unique ? (
                                                    <Badge>{t("activity.indexes.unique")}</Badge>
                                                ) : null}
                                                {index.unused ? (
                                                    <Badge variant="warning" title={t("activity.indexes.unusedWhy")}>
                                                        {t("activity.indexes.unused")}
                                                    </Badge>
                                                ) : null}
                                            </div>
                                        </td>
                                        <td className="max-w-56 px-3 py-2">
                                            <span className="block truncate font-mono text-xs" title={`${index.schema}.${index.table}`}>
                                                {index.table}
                                            </span>
                                        </td>
                                        <Cell>{formatBytes(index.bytes)}</Cell>
                                        <Cell>{grouped(index.scans)}</Cell>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}

function RowsSkeleton() {
    return (
        <div className="flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((row) => (
                <div key={row} className="h-7 animate-pulse rounded bg-muted" />
            ))}
        </div>
    );
}
