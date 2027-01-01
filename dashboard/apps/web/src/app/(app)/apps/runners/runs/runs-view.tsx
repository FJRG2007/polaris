"use client";

/**
 * The run list.
 *
 * A run answers three questions in the order they get asked: what was it, did it
 * run, and if not, why not. The refused ones are the reason this screen exists -
 * somebody is looking at a red check on their pull request and this is the only
 * place that says a machine turned it down and what to change.
 *
 * The filters narrow what is already loaded rather than going back to the server:
 * the list is bounded to a page, everything the filters need is in each row, and
 * a round trip to hide thirty rows would be slower than reading them.
 */

import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useDisplayFormat } from "@/components/display-format";
import type { RunnerRunView } from "@/lib/runners/runner-runs";
import { outcomeOf, type RunnerRunOutcome } from "@polaris/core";
import { Badge, Button, Card, CardBody, Input, Select, cn } from "@polaris/ui";
import { CircleSlash, Download, ExternalLink, TriangleAlert } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { runnerText } from "@/lib/runners/words";
import { RunnerError } from "../runner-error";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

const OUTCOMES: readonly RunnerRunOutcome[] = ["ran", "running", "refused", "failed"];

function outcomeLabel(t: NamespaceTranslator<"runners">, outcome: RunnerRunOutcome): string {
    return t(`runs.outcomes.${outcome}` as NamespaceKey<"runners">);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOWS = ["all", "1", "7", "30"] as const;

/** A spreadsheet runs a cell that starts with one of these as a formula. */
const csvCell = (value: string) => `"${(/^[=+\-@]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

function exportRuns(runs: readonly RunnerRunView[]) {
    const columns = ["startedAt", "target", "workflow", "jobName", "event", "ref", "actor", "poolName", "hostName", "seconds"] as const;
    const rows = [
        [...columns, "outcome", "reason"],
        ...runs.map((run) => [
            ...columns.map((column) => String(run[column] ?? "")),
            outcomeOf(run),
            run.refusedReason ?? run.error ?? ""
        ])
    ];
    const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "runs.csv";
    link.click();
    URL.revokeObjectURL(url);
}

const OUTCOME_TONE: Record<RunnerRunOutcome, "neutral" | "primary" | "warning" | "danger"> = {
    ran: "neutral",
    running: "primary",
    refused: "warning",
    failed: "danger"
};

export function RunsView({
    runs,
    pools,
    targets
}: {
    runs: RunnerRunView[];
    pools: Array<{ id: string; name: string }>;
    targets: string[];
}) {
    const t = useTranslations("runners");
    // The filters live in the address, so a filtered list can be sent to somebody.
    const params = useSearchParams();
    const [filters, setFilters] = useState(() => ({
        pool: params.get("pool") ?? "all",
        target: params.get("repo") ?? "all",
        outcome: params.get("outcome") ?? "all",
        days: params.get("days") ?? "all",
        query: params.get("q") ?? ""
    }));
    const { pool, target, outcome, days, query } = filters;

    function filter(change: Partial<typeof filters>) {
        const next = { ...filters, ...change };
        setFilters(next);
        const search = new URLSearchParams(
            Object.entries({ pool: next.pool, repo: next.target, outcome: next.outcome, days: next.days, q: next.query })
                .filter(([, value]) => value !== "all" && value !== "")
        ).toString();
        window.history.replaceState(null, "", search ? `?${search}` : window.location.pathname);
    }
    const setPool = (value: string) => filter({ pool: value });
    const setTarget = (value: string) => filter({ target: value });
    const setOutcome = (value: string) => filter({ outcome: value });

    const shown = useMemo(
        () =>
            runs.filter((run) => {
                if (pool !== "all" && run.poolId !== pool) return false;
                if (target !== "all" && run.target !== target) return false;
                if (outcome !== "all" && outcomeOf(run) !== outcome) return false;
                if (days !== "all" && Date.now() - Date.parse(run.startedAt) > Number(days) * DAY_MS) return false;
                const text = [run.workflow, run.jobName, run.target, run.ref, run.actor].join(" ").toLowerCase();
                return text.includes(query.trim().toLowerCase());
            }),
        [runs, pool, target, outcome, days, query]
    );

    if (runs.length === 0) {
        return (
            <Card>
                <CardBody className="flex flex-col items-start gap-2">
                    <p className="text-sm">{t("runs.none")}</p>
                    <p className="max-w-lg text-xs text-muted-foreground">{t("runs.noneHint")}</p>
                    <Button asChild size="sm" variant="ghost">
                        <Link href="/apps/runners/pools">{t("runs.openPools")}</Link>
                    </Button>
                </CardBody>
            </Card>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    type="search"
                    className="w-56"
                    aria-label={t("runs.search")}
                    placeholder={t("runs.search")}
                    value={query}
                    onChange={(event) => filter({ query: event.target.value })}
                />
                <Select
                    aria-label={t("runs.when")}
                    value={days}
                    onValueChange={(value) => filter({ days: value })}
                    className="w-40"
                    options={WINDOWS.map((value) => ({ value, label: t(`runs.windows.d${value}` as NamespaceKey<"runners">) }))}
                />
                {pools.length > 1 ? (
                    <Select
                        aria-label={t("runs.pool")}
                        value={pool}
                        onValueChange={setPool}
                        className="w-44"
                        options={[
                            { value: "all", label: t("runs.everyPool") },
                            ...pools.map((entry) => ({ value: entry.id, label: entry.name }))
                        ]}
                    />
                ) : null}
                {targets.length > 1 ? (
                    <Select
                        aria-label={t("runs.repository")}
                        value={target}
                        onValueChange={setTarget}
                        className="w-60"
                        options={[
                            { value: "all", label: t("runs.everyRepository") },
                            ...targets.map((entry) => ({ value: entry, label: entry }))
                        ]}
                    />
                ) : null}
                <Select
                    aria-label={t("runs.outcome")}
                    value={outcome}
                    onValueChange={setOutcome}
                    className="w-44"
                    options={[
                        { value: "all", label: t("runs.everyOutcome") },
                        ...OUTCOMES.map((entry) => ({ value: entry, label: outcomeLabel(t, entry) }))
                    ]}
                />
                <span className="ms-auto text-xs text-muted-foreground">
                    {shown.length === runs.length
                        ? t("runs.count", { count: runs.length })
                        : t("runs.countOf", { shown: shown.length, total: runs.length })}
                </span>
                <Button size="sm" variant="ghost" disabled={shown.length === 0} onClick={() => exportRuns(shown)}>
                    <Download className="size-4" /> {t("runs.export")}
                </Button>
            </div>

            {shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("runs.noMatch")}</p>
            ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[46rem] text-start text-xs">
                        <thead className="bg-muted/40 text-muted-foreground">
                            <tr>
                                {["outcome", "job", "repository", "trigger", "machine", "started", "link"].map((column) => (
                                    <th key={column} scope="col" className="px-3 py-2 font-medium">
                                        {t(`runs.columns.${column}` as NamespaceKey<"runners">)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((run) => (
                                <RunRow key={run.id} run={run} />
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

function RunRow({ run }: { run: RunnerRunView }) {
    const t = useTranslations("runners");
    const outcome = outcomeOf(run);
    const href = run.runId ? `https://github.com/${run.target}/actions/runs/${run.runId}` : null;
    const reason = run.refusedReason ?? run.error;

    return (
        <Fragment>
            <tr className="border-t border-border align-top">
                <td className="px-3 py-2">
                    <Badge variant={OUTCOME_TONE[outcome]}>{outcomeLabel(t, outcome)}</Badge>
                </td>
                <td className="px-3 py-2">
                    <span className="block break-words font-medium">
                        {run.workflow ??
                            t(
                                outcome === "failed"
                                    ? "runs.neverStarted"
                                    : outcome === "running"
                                      ? "runs.runningJob"
                                      : "runs.unnamedJob"
                            )}
                    </span>
                    <span className="block break-words text-muted-foreground">{run.jobName}</span>
                </td>
                <td className="break-all px-3 py-2">{run.target}</td>
                <td className="break-words px-3 py-2 text-muted-foreground">
                    {[run.event, run.ref, run.actor].filter(Boolean).join(", ")}
                </td>
                <td className="px-3 py-2 text-muted-foreground">
                    <span className="block">{run.hostName}</span>
                    <span className="block">{run.poolName}</span>
                </td>
                <td className="px-3 py-2 text-muted-foreground">
                    <Started at={run.startedAt} seconds={run.seconds} />
                </td>
                <td className="px-3 py-2">
                    {href ? (
                        <Button asChild size="icon" variant="ghost" aria-label={t("runs.openRun")} title={t("runs.openOnGithub")}>
                            <a href={href} target="_blank" rel="noreferrer noopener">
                                <ExternalLink className="size-4" />
                            </a>
                        </Button>
                    ) : null}
                </td>
            </tr>
            {reason ? (
                <tr>
                    <td colSpan={7} className="px-3 pb-2">
                        <Reason
                            tone={run.refusedReason ? "warning" : "danger"}
                            icon={
                                run.refusedReason ? (
                                    <CircleSlash className="size-3.5" />
                                ) : (
                                    <TriangleAlert className="size-3.5" />
                                )
                            }
                        >
                            {run.refusedReason ? runnerText(t, reason) : <RunnerError error={reason} />}{" "}
                            {run.refusedReason ? (
                                <Link href={`/apps/runners/repos/${run.target}?tab=settings`} className="underline">
                                    {t("runs.changeAllowed")}
                                </Link>
                            ) : null}
                        </Reason>
                    </td>
                </tr>
            ) : null}
        </Fragment>
    );
}

/** When it started and how long it held the machine, in the date order and clock
 *  this dashboard was set to rather than the browser's guess at them. */
function Started({ at, seconds }: { at: string; seconds: number | null }) {
    const format = useDisplayFormat();
    return (
        <span>
            {format.dateTime(at)}
            {seconds === null ? "" : ` - ${duration(seconds)}`}
        </span>
    );
}

function duration(seconds: number): string {
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function Reason({
    tone,
    icon,
    children
}: {
    tone: "warning" | "danger";
    icon: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <p
            className={cn(
                "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
                tone === "warning" ? "border-warning-edge bg-warning-soft" : "border-danger-edge bg-danger-soft"
            )}
        >
            {icon}
            <span className="min-w-0">{children}</span>
        </p>
    );
}
