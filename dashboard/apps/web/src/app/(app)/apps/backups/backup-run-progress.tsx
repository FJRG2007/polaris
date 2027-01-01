"use client";

/**
 * One backup run as it happens: the bar, the time left and the steps taken, the
 * way the Updates screen shows an update - the same `ProgressBar` and the same
 * `LogViewer`. A failed run says what went wrong in plain words, with what was
 * reported kept underneath for whoever has to ask for help.
 */

import type { JobRow } from "./types";
import type { Restored } from "@/lib/backups/progress";
import { useDisplayFormat } from "@/components/display-format";
import { formatBytes } from "@polaris/core";
import { failureKind } from "@/lib/backups/failure-words";
import { LogViewer } from "@/components/log-viewer";
import { ProgressBar, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

type Words = NamespaceTranslator<"backups">;

/** The line the time left is drawn as. */
export function remainingText(t: Words, progress: NonNullable<JobRow["progress"]>): string {
    if (progress.overdue) return t("progress.longer");
    if (progress.remainingMs === null) return t("progress.unknown");
    if (progress.remainingMs < 60_000) return t("progress.almost");
    return t("progress.left", { minutes: Math.ceil(progress.remainingMs / 60_000) });
}

/** How much has moved, said against the total when there is one. */
function amountText(
    t: Words,
    progress: NonNullable<JobRow["progress"]>,
    running: boolean
): string {
    const done = formatBytes(BigInt(Math.round(progress.doneBytes)));
    if (progress.totalBytes === null) return running ? t("progress.doneOnly", { done }) : done;
    return t("progress.done", {
        done,
        total: formatBytes(BigInt(Math.round(progress.totalBytes)))
    });
}

export function BackupRunProgress({ job, compact = false }: { job: JobRow; compact?: boolean }) {
    const t = useTranslations("backups");
    const progress = job.progress ?? null;
    const failed = job.status === "failed";
    const restore = job.type === "restore";
    const running = job.status === "running";
    const percent =
        job.status === "succeeded"
            ? 100
            : progress?.fraction == null
              ? null
              : Math.floor(progress.fraction * 100);
    const hint = running && progress ? remainingText(t, progress) : null;
    const lines = (progress?.steps ?? [])
        .map(
            (step) =>
                `${new Date(step.at).toISOString()} ${t(`progress.steps.${step.code}` as NamespaceKey<"backups">, step.params ?? {})}`
        )
        .join("\n");
    const state = running ? "running" : failed ? "failed" : "succeeded";
    const title = t(restore ? `progress.restore.${state}` : `progress.${state}`);
    const kind = failed ? failureKind(job.error, progress?.steps) : null;

    if (compact) {
        return (
            <div className="mt-1 flex flex-col gap-1" aria-live="polite">
                <ProgressBar
                    className="h-1"
                    aria-label={t("progress.label")}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent ?? undefined}
                    aria-valuetext={hint ?? title}
                    value={percent}
                />
                <p className={settingType.hint}>
                    {hint
                        ? `${amountText(t, progress as NonNullable<typeof progress>, running)} - ${hint}`
                        : title}
                </p>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-2" data-testid="backup-run-progress">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="min-w-0 text-sm font-medium">{title}</p>
                {progress && (running || percent !== null) ? (
                    <p className={`${settingType.hint} min-w-0 tabular-nums`}>
                        {amountText(t, progress, running)}
                    </p>
                ) : null}
            </div>
            <div className="flex flex-col gap-1" aria-live="polite">
                <ProgressBar
                    className="h-1.5"
                    tone={failed ? "danger" : "primary"}
                    animated={running}
                    aria-label={t("progress.label")}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={
                        running && percent === null ? undefined : (percent ?? (failed ? 0 : 100))
                    }
                    aria-valuetext={hint ?? title}
                    value={running ? percent : failed ? (percent ?? 0) : 100}
                />
                {hint ? <p className={settingType.hint}>{hint}</p> : null}
            </div>
            {failed ? (
                <div className="flex flex-col gap-1">
                    <p className={settingType.error}>
                        {restore
                            ? t(
                                  kind === "stopped"
                                      ? "progress.restore.stopped"
                                      : "progress.restore.other"
                              )
                            : t(`progress.failure.${kind}` as NamespaceKey<"backups">)}
                    </p>
                    {job.error ? (
                        <p className="break-words text-xs text-muted-foreground">
                            {t("progress.detail")}: {job.error}
                        </p>
                    ) : null}
                </div>
            ) : null}
            {progress?.restored ? <RestoredReport restored={progress.restored} /> : null}
            {progress ? (
                <LogViewer
                    log={lines}
                    name="backup-run"
                    className="h-40"
                    emptyText={t("progress.logEmpty")}
                    header={
                        <span className="font-medium text-foreground">{t("progress.log")}</span>
                    }
                />
            ) : null}
        </div>
    );
}

/** What a restore put back: how much, and what each thing holds. */
export function RestoredReport({ restored }: { restored: Restored }) {
    const t = useTranslations("backups");
    const format = useDisplayFormat();
    if (restored.count === 0)
        return <p className={`${settingType.body} text-warning-ink`}>{t("progress.restore.none")}</p>;
    const named = restored.items;
    const total = (
        <span className={settingType.body}>
            {t(`progress.restore.${restored.unit}`, { count: restored.count })}
            {restored.rows === null
                ? ""
                : ` - ${t("progress.restore.rows", { count: restored.rows })}`}
        </span>
    );
    if (named.length === 0) return <p>{total}</p>;
    return (
        <details className="min-w-0 rounded-md border border-border px-3 py-2">
            <summary className="cursor-pointer" title={t("progress.restore.show")}>
                {total}
            </summary>
            <ul className="mt-2 flex max-h-56 flex-col gap-1 overflow-y-auto overscroll-contain text-xs">
                {named.map((item) => (
                    <li key={item.name} className="flex min-w-0 justify-between gap-3">
                        <span className="min-w-0 truncate" title={item.name}>
                            {item.name}
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                            {item.rows === null
                                ? t("progress.restore.uncounted")
                                : format.number(item.rows)}
                        </span>
                    </li>
                ))}
                {restored.count > named.length ? (
                    <li className="text-muted-foreground">
                        {t("progress.restore.more", { count: restored.count - named.length })}
                    </li>
                ) : null}
            </ul>
        </details>
    );
}
