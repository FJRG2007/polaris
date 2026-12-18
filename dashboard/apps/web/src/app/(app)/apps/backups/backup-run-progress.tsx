"use client";

/**
 * One backup run as it happens: the bar, the time left and the steps taken, the
 * way the Updates screen shows an update - the same `ProgressBar` and the same
 * `LogViewer`. A failed run says what went wrong in plain words, with what was
 * reported kept underneath for whoever has to ask for help.
 */

import type { JobRow } from "./types";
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
function amountText(t: Words, progress: NonNullable<JobRow["progress"]>): string {
    const done = formatBytes(BigInt(Math.round(progress.doneBytes)));
    if (progress.totalBytes === null) return t("progress.doneOnly", { done });
    return t("progress.done", {
        done,
        total: formatBytes(BigInt(Math.round(progress.totalBytes)))
    });
}

export function BackupRunProgress({ job, compact = false }: { job: JobRow; compact?: boolean }) {
    const t = useTranslations("backups");
    const progress = job.progress ?? null;
    const failed = job.status === "failed";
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
    const title = running
        ? t("progress.running")
        : failed
          ? t("progress.failed")
          : t("progress.succeeded");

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
                        ? `${amountText(t, progress as NonNullable<typeof progress>)} - ${hint}`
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
                        {amountText(t, progress)}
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
                        {t(
                            `progress.failure.${failureKind(job.error, progress?.steps)}` as NamespaceKey<"backups">
                        )}
                    </p>
                    {job.error ? (
                        <p className="break-words text-xs text-muted-foreground">
                            {t("progress.detail")}: {job.error}
                        </p>
                    ) : null}
                </div>
            ) : null}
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
