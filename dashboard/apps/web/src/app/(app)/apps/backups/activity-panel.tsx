"use client";

/**
 * What has run.
 *
 * Successes included, because the question this is usually opened for is "is it
 * still running" rather than "what broke" - and a log that only records failures
 * cannot answer the first one.
 */

import Link from "next/link";
import type { JobRow } from "./types";
import { BackupRunProgress, RestoredReport } from "./backup-run-progress";
import { readJson } from "@/lib/read-json";
import { formatBytes } from "@polaris/core";
import { useEffect, useState } from "react";
import { Badge, Card, Skeleton } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

type Words = NamespaceTranslator<"backups">;

/** How often the list is read again while a run is in progress. */
const POLL_MS = 3_000;

/** The job types and statuses the service writes, each said as `activity.verbs.<type>`
 *  and `activity.statuses.<status>`; one a newer service adds shows as it came. */
const VERBS = new Set(["backup", "restore", "prune", "replicate"]);
const STATUSES = new Set(["succeeded", "failed", "running", "pending"]);

function verb(t: Words, type: string): string {
    return VERBS.has(type) ? t(`activity.verbs.${type}` as NamespaceKey<"backups">) : type;
}

function statusWord(t: Words, status: string): string {
    return STATUSES.has(status)
        ? t(`activity.statuses.${status}` as NamespaceKey<"backups">)
        : status;
}

export function ActivityPanel() {
    const t = useTranslations("backups");
    const format = useDisplayFormat();
    const [jobs, setJobs] = useState<JobRow[] | null>(null);

    const running = jobs?.some((job) => job.status === "running") ?? false;

    useEffect(() => {
        let live = true;
        const read = () =>
            readJson<{ jobs: JobRow[] }>("/api/backups/activity").then((data) => {
                // A failed read shows an empty history rather than skeletons that
                // never resolve; the console's own banner says what went wrong.
                if (live) setJobs(data.ok ? data.value.jobs : (current) => current ?? []);
            });
        void read();
        // A run in progress is re-read every few seconds, so its bar moves and
        // another tab sees it end.
        const timer = running ? setInterval(() => void read(), POLL_MS) : null;
        return () => {
            live = false;
            if (timer) clearInterval(timer);
        };
    }, [running]);

    if (jobs === null) {
        return (
            <div className="flex flex-col gap-2">
                {Array.from({ length: 4 }, (_, index) => (
                    <Skeleton key={index} className="h-12 w-full" />
                ))}
            </div>
        );
    }

    if (jobs.length === 0) {
        return (
            <Card>
                <p className="py-10 text-center text-sm text-muted-foreground">
                    {t("activity.none")}
                </p>
            </Card>
        );
    }

    return (
        <Card>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="border-b border-border text-start text-xs text-muted-foreground">
                        <tr>
                            <th className="px-3 py-2 font-medium">{t("activity.columns.what")}</th>
                            <th className="px-3 py-2 font-medium">
                                {t("activity.columns.started")}
                            </th>
                            <th className="px-3 py-2 font-medium">{t("activity.columns.took")}</th>
                            <th className="px-3 py-2 text-end font-medium">
                                {t("table.columns.size")}
                            </th>
                            <th className="px-3 py-2 font-medium">
                                {t("activity.columns.result")}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {jobs.map((job) => (
                            <tr key={job.id} className="border-b border-border last:border-0">
                                <td className="px-3 py-2.5">
                                    <span className="text-muted-foreground">
                                        {verb(t, job.type)}{" "}
                                    </span>
                                    {job.resourceId && job.resourceName ? (
                                        <Link
                                            href={`/apps/backups/${job.resourceId}`}
                                            className="font-medium hover:underline"
                                        >
                                            {job.resourceName}
                                        </Link>
                                    ) : (
                                        <span className="font-medium">
                                            {job.resourceName ?? t("activity.removed")}
                                        </span>
                                    )}
                                    <span className="ms-2 text-xs text-muted-foreground">
                                        {job.trigger === "scheduled"
                                            ? t("activity.triggers.scheduled")
                                            : job.trigger === "pre-restore"
                                              ? t("activity.triggers.preRestore")
                                              : job.trigger === "pre-upgrade"
                                                ? t("activity.triggers.preUpgrade")
                                                : t("activity.triggers.manual")}
                                    </span>
                                    {job.status === "running" && job.progress ? (
                                        <BackupRunProgress job={job} compact />
                                    ) : null}
                                    {job.error ? (
                                        <p className="text-xs text-danger">{job.error}</p>
                                    ) : null}
                                    {job.status === "succeeded" && job.progress?.restored ? (
                                        <div className="mt-1 max-w-md">
                                            <RestoredReport restored={job.progress.restored} />
                                        </div>
                                    ) : null}
                                </td>
                                <td className="px-3 py-2.5 text-muted-foreground">
                                    {format.dateTime(job.startedAt)}
                                </td>
                                <td className="px-3 py-2.5 text-muted-foreground">
                                    {job.finishedAt
                                        ? formatElapsed(job.startedAt, job.finishedAt, t)
                                        : t("activity.stillRunning")}
                                </td>
                                <td className="px-3 py-2.5 text-end tabular-nums text-muted-foreground">
                                    {job.bytes ? formatBytes(BigInt(job.bytes)) : "-"}
                                </td>
                                <td className="px-3 py-2.5">
                                    <Badge
                                        variant={
                                            job.status === "failed"
                                                ? "danger"
                                                : job.status === "running"
                                                  ? "neutral"
                                                  : "success"
                                        }
                                    >
                                        {statusWord(t, job.status)}
                                    </Badge>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </Card>
    );
}

/** How long it took, in the coarsest unit that still says something. */
function formatElapsed(from: string, to: string, t: Words): string {
    const ms = new Date(to).getTime() - new Date(from).getTime();
    if (ms < 1000) return t("activity.underSecond");
    const seconds = Math.round(ms / 1000);
    if (seconds < 90) return `${seconds}s`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return `${minutes}m`;
    return `${Math.round(minutes / 60)}h`;
}
