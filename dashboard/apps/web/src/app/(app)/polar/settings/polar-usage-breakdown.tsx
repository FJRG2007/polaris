"use client";

/**
 * The period split by day, model, provider, project or repository, or
 * conversation, in one table that sorts by any column and exports as CSV.
 */

import Link from "next/link";
import { useState } from "react";
import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { useDisplayFormat } from "@/components/display-format";
import { modelLabel } from "@/components/polar/routing-editor";
import { formatTokens, formatUsd } from "@/lib/polar/usage-format";
import type { PolarUsageReport } from "@/lib/polar/usage-report-shape";
import { Button, SegmentedControl, cn, settingType } from "@polaris/ui";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { ModelSelectorProvider } from "@/components/polar/elements/model-selector";
import { sortRows, toCsv, type UsageSortKey, type UsageTableRow } from "@/lib/polar/usage-table";

export type UsageDimension = "day" | "model" | "provider" | "place" | "conversation";

type Row = UsageTableRow & { readonly href?: string };

/** How many rows are drawn before "show all". */
const FIRST = 20;

export function UsageBreakdown({
    report,
    providers,
    initial = "model"
}: {
    report: PolarUsageReport;
    providers: ModelSelectorProvider[] | null;
    initial?: UsageDimension;
}) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const numberLocale = useDisplayFormat().numberLocale;
    const [picked, setPicked] = useState<UsageDimension>(initial);
    const [sort, setSort] = useState<{ key: UsageSortKey; ascending: boolean } | null>(null);
    const [all, setAll] = useState(false);
    const places = report.extras?.places ?? [];
    const dimensions: UsageDimension[] = [
        "model",
        "provider",
        "day",
        ...(places.length ? ["place" as const] : []),
        "conversation"
    ];
    const dimension = dimensions.includes(picked) ? picked : "model";

    const providerName = (slug: string) =>
        providers?.find((entry) => entry.provider === slug)?.name ?? slug;
    const rowsFor = (): Row[] => {
        if (dimension === "day") {
            const format = new Intl.DateTimeFormat(locale, {
                month: "short",
                day: "numeric",
                timeZone: "UTC",
                ...(report.bucket === "hour" ? { hour: "numeric" } : {})
            });
            return report.days
                .filter((day) => day.answers > 0)
                .map((day) => ({ id: String(day.t), name: format.format(day.t), ...day }));
        }
        if (dimension === "model" || dimension === "provider") {
            const grouped = new Map<string, Row>();
            for (const model of report.models) {
                const id =
                    dimension === "model" ? `${model.provider}/${model.model}` : model.provider;
                const before = grouped.get(id);
                grouped.set(id, {
                    id,
                    name:
                        dimension === "model"
                            ? modelLabel(
                                  { provider: model.provider, model: model.model },
                                  providers
                              ).label
                            : providerName(model.provider),
                    answers: (before?.answers ?? 0) + model.answers,
                    inputTokens: (before?.inputTokens ?? 0) + model.inputTokens,
                    outputTokens: (before?.outputTokens ?? 0) + model.outputTokens,
                    costUsd: (before?.costUsd ?? 0) + model.costUsd
                });
            }
            return [...grouped.values()];
        }
        if (dimension === "place")
            return places.map((place) => ({
                ...place,
                name:
                    place.name ??
                    t(
                        place.kind === "project"
                            ? "usageReport.noProject"
                            : "usageReport.noRepository"
                    ),
                ...(place.kind === "repository" ? {} : {})
            }));
        return report.chats.map((chat) => ({
            id: chat.threadId,
            name: chat.title ?? t("usageReport.deletedChat"),
            href: chat.title === null ? undefined : `/polar?thread=${chat.threadId}`,
            answers: chat.answers,
            inputTokens: chat.tokens,
            outputTokens: 0,
            costUsd: chat.costUsd
        }));
    };
    const unsorted = rowsFor();
    const rows = sort ? sortRows(unsorted, sort.key, sort.ascending) : unsorted;
    const shown = all ? rows : rows.slice(0, FIRST);
    // Chats are known by their total only, so they have one token column.
    const split = dimension !== "conversation";

    const columns: Array<{ key: UsageSortKey; label: string }> = [
        { key: "name", label: t(`usageReport.dimensions.${dimension}`) },
        { key: "answers", label: t("usageReport.answers") },
        { key: "inputTokens", label: split ? t("usageReport.input") : t("usageReport.tokens") },
        ...(split ? [{ key: "outputTokens" as const, label: t("usageReport.output") }] : []),
        { key: "costUsd", label: t("usageReport.cost") }
    ];

    const download = () => {
        const header = [
            t(`usageReport.dimensions.${dimension}`),
            t("usageReport.answers"),
            t("usageReport.input"),
            t("usageReport.output"),
            t("usageReport.cost")
        ];
        // The mark tells a spreadsheet the file is UTF-8.
        const url = URL.createObjectURL(
            new Blob(["\ufeff", toCsv(header, rows)], { type: "text/csv;charset=utf-8" })
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = `polar-usage-${dimension}-${report.range}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-foreground">
                    {t("usageReport.breakdown")}
                </h3>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                    <SegmentedControl
                        aria-label={t("usageReport.breakdown")}
                        value={dimension}
                        onValueChange={(next) => {
                            setPicked(next);
                            setSort(null);
                            setAll(false);
                        }}
                        options={dimensions.map((value) => ({
                            value,
                            label: t(`usageReport.dimensions.${value}`)
                        }))}
                        className="max-w-full overflow-x-auto"
                    />
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={download}
                        disabled={rows.length === 0}
                    >
                        <Download className="size-3.5 shrink-0" />
                        {t("usageReport.export")}
                    </Button>
                </div>
            </div>
            <div className="overflow-x-auto rounded-md border border-border [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
                <table className={cn(settingType.body, "w-full", "min-w-[18rem]")}>
                    <thead className="bg-surface/60">
                        <tr>
                            {columns.map((column, index) => (
                                <th
                                    key={column.key}
                                    aria-sort={
                                        sort?.key === column.key
                                            ? sort.ascending
                                                ? "ascending"
                                                : "descending"
                                            : "none"
                                    }
                                    className={cn(
                                        "whitespace-nowrap px-3 py-2 font-medium",
                                        index === 0 ? "w-full max-w-0 text-start" : "text-end",
                                        // A phone shows tokens and cost; the export has every column.
                                        column.key === "answers" && "hidden sm:table-cell"
                                    )}
                                >
                                    <button
                                        type="button"
                                        className="inline-flex items-center gap-1 hover:underline pointer-coarse:min-h-8"
                                        onClick={() =>
                                            setSort((current) => ({
                                                key: column.key,
                                                // Numbers start from the largest, names from A.
                                                ascending:
                                                    current?.key === column.key
                                                        ? !current.ascending
                                                        : column.key === "name"
                                            }))
                                        }
                                    >
                                        {column.label}
                                        {sort?.key !== column.key ? null : sort.ascending ? (
                                            <ArrowUp className="size-3 shrink-0" aria-hidden />
                                        ) : (
                                            <ArrowDown className="size-3 shrink-0" aria-hidden />
                                        )}
                                    </button>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={columns.length}
                                    className={cn(settingType.hint, "px-3 py-4 text-center")}
                                >
                                    {t("usageReport.empty")}
                                </td>
                            </tr>
                        ) : (
                            shown.map((row) => (
                                <tr key={row.id} className="border-t border-border">
                                    <td className="w-full max-w-0 px-3 py-2">
                                        {row.href ? (
                                            <Link
                                                href={row.href}
                                                className="block truncate hover:underline"
                                                title={row.name}
                                            >
                                                {row.name}
                                            </Link>
                                        ) : (
                                            <span className="block truncate" title={row.name}>
                                                {row.name}
                                            </span>
                                        )}
                                    </td>
                                    <td className="hidden whitespace-nowrap px-3 py-2 text-end tabular-nums sm:table-cell">
                                        {row.answers.toLocaleString(numberLocale)}
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">
                                        {formatTokens(row.inputTokens, locale, numberLocale)}
                                    </td>
                                    {split ? (
                                        <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">
                                            {formatTokens(row.outputTokens, locale, numberLocale)}
                                        </td>
                                    ) : null}
                                    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">
                                        {formatUsd(row.costUsd, numberLocale)}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
            {rows.length > FIRST ? (
                <Button
                    size="sm"
                    variant="ghost"
                    className="self-start"
                    onClick={() => setAll((value) => !value)}
                >
                    {all
                        ? t("usageReport.showFewer")
                        : t("usageReport.showAll", { count: rows.length })}
                </Button>
            ) : null}
        </div>
    );
}
