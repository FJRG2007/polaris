"use client";

/** The findings, filtered in the database and read a page at a time. */

import Link from "next/link";
import { severityVariant } from "./words";
import { listFindingsAction } from "./actions";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { FindingRow, FindingTotals } from "@/lib/code-review/security-findings";
import {
    CATEGORIES,
    REACHABILITY,
    SEVERITIES,
    STATUSES,
    type Category,
    type FindingFilters,
    type Reachability,
    type Severity,
    type FindingStatus
} from "@/lib/code-review/security-findings-schema";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    EmptyState,
    Select,
    Skeleton,
    settingType
} from "@polaris/ui";

const ALL = "all";
type Filters = Omit<FindingFilters, "cursor">;

export function FindingsList({
    repos,
    totals
}: {
    repos: Array<{ id: string; repoFullName: string }>;
    totals: FindingTotals;
}) {
    const t = useTranslations("polar");
    const [filters, setFilters] = useState<Filters>({
        repoId: null,
        severity: null,
        category: null,
        reachability: null,
        status: "open"
    });
    const [rows, setRows] = useState<FindingRow[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    /** Which request the screen is waiting for, so an older answer is dropped. */
    const latest = useRef(0);

    const load = useCallback(
        async (wanted: Filters, cursor: string | null) => {
            const mine = ++latest.current;
            setLoading(true);
            setError(null);
            const answer = await listFindingsAction({ ...wanted, cursor }).catch(() => ({
                error: t("codeReview.findings.errors.failed")
            }));
            if (mine !== latest.current) return;
            setLoading(false);
            if ("error" in answer) return setError(answer.error);
            setRows((current) => (cursor ? [...current, ...answer.rows] : answer.rows));
            setNext(answer.next);
        },
        [t]
    );

    useEffect(() => {
        setRows([]);
        setNext(null);
        void load(filters, null);
    }, [filters, load]);

    const select = <K extends keyof Filters>(
        key: K,
        label: string,
        options: Array<{ value: string; label: string }>
    ) => (
        <Select
            value={filters[key] ?? ALL}
            onValueChange={(value) =>
                setFilters((held) => ({ ...held, [key]: value === ALL ? null : value }))
            }
            aria-label={label}
            className={key === "repoId" ? "col-span-2 w-full sm:w-44" : "w-full sm:w-44"}
            options={[{ value: ALL, label }, ...options]}
        />
    );

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.findings.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-wrap gap-2">
                    {SEVERITIES.map((severity) => (
                        <Badge
                            key={severity}
                            variant={
                                totals.open[severity] ? severityVariant(severity) : "neutral"
                            }
                        >
                            {t(`codeReview.findings.severity.${severity}`)}: {totals.open[severity]}
                        </Badge>
                    ))}
                </div>
                <p className={settingType.hint}>
                    {t("codeReview.findings.trend", {
                        found: totals.found,
                        fixed: totals.fixed,
                        dismissed: totals.dismissed
                    })}
                </p>
                <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                    {select(
                        "repoId",
                        t("codeReview.findings.filters.repo"),
                        repos.map((repo) => ({ value: repo.id, label: repo.repoFullName }))
                    )}
                    {select(
                        "status",
                        t("codeReview.findings.filters.status"),
                        STATUSES.map((value: FindingStatus) => ({
                            value,
                            label: t(`codeReview.findings.status.${value}`)
                        }))
                    )}
                    {select(
                        "severity",
                        t("codeReview.findings.filters.severity"),
                        SEVERITIES.map((value: Severity) => ({
                            value,
                            label: t(`codeReview.findings.severity.${value}`)
                        }))
                    )}
                    {select(
                        "category",
                        t("codeReview.findings.filters.category"),
                        CATEGORIES.map((value: Category) => ({
                            value,
                            label: t(`codeReview.findings.category.${value}`)
                        }))
                    )}
                    {select(
                        "reachability",
                        t("codeReview.findings.filters.reachability"),
                        REACHABILITY.map((value: Reachability) => ({
                            value,
                            label: t(`codeReview.findings.reachability.${value}`)
                        }))
                    )}
                </div>
                {error ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2">
                        <p className={settingType.error}>{error}</p>
                        <Button size="sm" variant="ghost" onClick={() => void load(filters, null)}>
                            {t("codeReview.findings.retry")}
                        </Button>
                    </div>
                ) : null}
                <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {rows.map((row) => (
                        <li key={row.id} className="flex min-w-0 flex-col gap-1 py-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <Badge variant={severityVariant(row.severity)}>
                                    {t(`codeReview.findings.severity.${row.severity as Severity}`)}
                                </Badge>
                                <Link
                                    href={`/polar/code-review/security/${row.id}`}
                                    className={`min-w-0 break-words font-medium hover:underline ${settingType.body}`}
                                >
                                    {row.title}
                                </Link>
                            </div>
                            <p className={`min-w-0 break-words ${settingType.hint}`}>
                                {[
                                    row.repoFullName,
                                    `${row.path}:${row.line}`,
                                    t(`codeReview.findings.category.${row.category as Category}`),
                                    t(
                                        `codeReview.findings.reachability.${row.reachability as Reachability}`
                                    ),
                                    t(
                                        `codeReview.findings.status.${row.status as FindingStatus}`
                                    ),
                                    ...(row.prNumber ? [`#${row.prNumber}`] : [])
                                ].join(" - ")}
                            </p>
                        </li>
                    ))}
                </ul>
                {loading ? <Skeleton className="h-16 w-full" /> : null}
                {!loading && !error && rows.length === 0 ? (
                    <EmptyState bare title={t("codeReview.findings.empty")} />
                ) : null}
                {next && !loading ? (
                    <Button variant="ghost" onClick={() => void load(filters, next)}>
                        {t("codeReview.findings.more")}
                    </Button>
                ) : null}
            </CardBody>
        </Card>
    );
}
