"use client";

/**
 * Latency per statement: which queries the database spends its time on, how long
 * each takes, and how that splits between reads and writes.
 *
 * Needs `pg_stat_statements`. When it is not recording, this says which of the
 * few reasons it is and offers the button that fixes it where Polaris can - load
 * it on a database Polaris runs (a short restart, confirmed first), or create the
 * extension where the library is already loaded. Where it is genuinely the
 * server's own configuration, the setting that has to change is named exactly.
 */

import * as fmt from "./format";
import { Loader2 } from "lucide-react";
import { useRegion } from "./use-region";
import { useDataSource } from "../data-source";
import { grouped } from "@/app/(app)/apps/firewall/grouped";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { StatementKind, StatementRow, StatementsReport } from "@/lib/data/analytics/types";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    SegmentedControl,
    Select
} from "@polaris/ui";
import { useMemo, useState } from "react";

const POLL_MS = 60_000;

const SORTS = ["total", "mean", "calls"] as const;
type Sort = (typeof SORTS)[number];
type Filter = "all" | "read" | "write";

const ORDER: Record<Sort, (row: StatementRow) => number> = {
    total: (row) => row.totalMs,
    mean: (row) => row.meanMs,
    calls: (row) => row.calls
};

const KIND_TONE: Record<StatementKind, "primary" | "warning" | "neutral"> = {
    read: "primary",
    write: "warning",
    other: "neutral"
};

export function StatementsSection() {
    const t = useTranslations("databases");
    const source = useDataSource();
    const region = useRegion<StatementsReport>(
        `${source.key}:statements`,
        async () => {
            const answer = await source.activityStatements();
            return { value: answer.statements, error: answer.error };
        },
        POLL_MS
    );
    const [sort, setSort] = useState<Sort>("total");
    const [filter, setFilter] = useState<Filter>("all");
    const [confirming, setConfirming] = useState(false);
    const [enabling, setEnabling] = useState(false);
    const [failure, setFailure] = useState("");
    const report = region.value;

    const rows = useMemo(() => {
        if (!report) return [];
        const kept = filter === "all" ? report.statements : report.statements.filter((row) => row.kind === filter);
        return [...kept].sort((a, b) => ORDER[sort](b) - ORDER[sort](a));
    }, [report, sort, filter]);

    async function enable() {
        setEnabling(true);
        setFailure("");
        const answer = await source.enableStatements();
        setEnabling(false);
        setConfirming(false);
        if (answer.error) setFailure(answer.error);
        else if (answer.outcome && !answer.outcome.done) {
            setFailure(t(`activity.statements.failures.${answer.outcome.failure}`));
        }
        region.refresh();
    }

    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="me-auto min-w-0">
                        <h3 className="truncate text-sm font-medium">{t("activity.statements.title")}</h3>
                        <p className="text-xs text-muted-foreground">{t("activity.statements.note")}</p>
                    </div>
                    {report?.state === "ready" ? (
                        <>
                            <SegmentedControl
                                size="sm"
                                aria-label={t("activity.statements.kind")}
                                value={filter}
                                onValueChange={setFilter}
                                options={[
                                    { value: "all", label: t("activity.statements.kinds.all") },
                                    { value: "read", label: t("activity.statements.kinds.read") },
                                    { value: "write", label: t("activity.statements.kinds.write") }
                                ]}
                            />
                            <Select
                                className="w-44"
                                value={sort}
                                onValueChange={(value) => setSort(value as Sort)}
                                aria-label={t("activity.tables.sortBy")}
                                options={SORTS.map((key) => ({
                                    value: key,
                                    label: t(`activity.statements.sorts.${key}`)
                                }))}
                            />
                        </>
                    ) : null}
                </div>

                {region.error && !report ? (
                    <p role="alert" className="text-sm text-danger">
                        {region.error}
                    </p>
                ) : report === null ? (
                    <div className="flex flex-col gap-2" aria-hidden="true">
                        {[0, 1, 2, 3].map((row) => (
                            <div key={row} className="h-7 animate-pulse rounded bg-muted" />
                        ))}
                    </div>
                ) : report.state !== "ready" ? (
                    <div className="flex flex-col items-start gap-2 rounded-md border border-border p-3">
                        <p className="text-sm">{t(`activity.statements.states.${report.state}`)}</p>
                        {report.canEnable ? (
                            <Button
                                size="sm"
                                disabled={enabling}
                                onClick={() => (report.state === "restart" ? setConfirming(true) : void enable())}
                            >
                                {enabling ? <Loader2 className="size-4 animate-spin" /> : null}
                                {t("activity.statements.enable")}
                            </Button>
                        ) : null}
                        {failure ? (
                            <p role="alert" className="text-xs text-danger">
                                {failure}
                            </p>
                        ) : null}
                    </div>
                ) : (
                    <>
                        <Totals report={report} />
                        {rows.length === 0 ? (
                            <p className="text-xs text-muted-foreground">{t("activity.statements.empty")}</p>
                        ) : (
                            <StatementTable rows={rows} />
                        )}
                    </>
                )}
            </CardBody>

            <Dialog open={confirming} onOpenChange={(open) => (enabling ? undefined : setConfirming(open))}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("activity.statements.confirmTitle")}</DialogTitle>
                        <DialogDescription>{t("activity.statements.confirmBody")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" disabled={enabling} onClick={() => setConfirming(false)}>
                            {t("activity.statements.cancel")}
                        </Button>
                        <Button disabled={enabling} onClick={() => void enable()}>
                            {enabling ? <Loader2 className="size-4 animate-spin" /> : null}
                            {t("activity.statements.confirm")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}

/** Reads against writes: how many, and how long each takes on average. */
function Totals({ report }: { report: StatementsReport }) {
    const t = useTranslations("databases");
    return (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(["read", "write"] as const).map((kind) => (
                <div key={kind} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border p-3">
                    <span className="truncate text-xs text-muted-foreground">
                        {t(`activity.statements.totals.${kind}`)}
                    </span>
                    <span className="text-lg font-semibold tabular-nums">
                        {fmt.millis(report.kinds[kind].meanMs)}
                    </span>
                    <span className="text-[0.6875rem] text-muted-foreground">
                        {t("activity.statements.totals.calls", { calls: grouped(report.kinds[kind].calls) })}
                    </span>
                </div>
            ))}
        </div>
    );
}

function StatementTable({ rows }: { rows: StatementRow[] }) {
    const t = useTranslations("databases");
    return (
        <div className="min-w-0 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
                <thead className="bg-surface text-xs text-muted-foreground">
                    <tr>
                        <th className="px-3 py-2 text-start font-medium">{t("activity.statements.cols.statement")}</th>
                        {(["calls", "total", "mean", "p95", "max", "rows", "hit"] as const).map((col) => (
                            <th key={col} className="whitespace-nowrap px-3 py-2 text-end font-medium">
                                {t(`activity.statements.cols.${col}`)}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, index) => (
                        <tr key={`${index}:${row.statement}`} className="border-t border-border align-top">
                            <td className="w-full min-w-64 max-w-[36rem] px-3 py-2">
                                <div className="flex min-w-0 flex-col gap-1">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <Badge variant={KIND_TONE[row.kind]}>
                                            {t(`activity.statements.kinds.${row.kind}`)}
                                        </Badge>
                                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                            {fmt.percent(row.share)}
                                        </span>
                                    </div>
                                    <code className="line-clamp-2 break-all text-xs" title={row.statement}>
                                        {row.statement}
                                    </code>
                                </div>
                            </td>
                            <Num>{grouped(row.calls)}</Num>
                            <Num>{fmt.millis(row.totalMs)}</Num>
                            <Num>{fmt.millis(row.meanMs)}</Num>
                            <Num>{fmt.millis(row.p95Ms)}</Num>
                            <Num>{fmt.millis(row.maxMs)}</Num>
                            <Num>{grouped(row.rows)}</Num>
                            <Num>{fmt.percent(row.cacheHit)}</Num>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

const Num = ({ children }: { children: string }) => (
    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">{children}</td>
);
