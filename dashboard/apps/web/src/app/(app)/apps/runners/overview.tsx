"use client";

/**
 * The pieces of the overview that say what is happening right now: the counts,
 * and each pool's slots. One block per job the pool may run at once, filled when
 * a job is on it, so a full queue is visible without reading a number.
 */

import { cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { RunnerPoolView } from "@/lib/runners/runner-service";

export function StatusStrip({ pools }: { pools: RunnerPoolView[] }) {
    const t = useTranslations("runners");
    const on = pools.filter((pool) => pool.enabled);
    const jobs = pools.flatMap((pool) => pool.jobs);
    const figures = [
        { label: t("status.pools"), value: `${on.length}/${pools.length}` },
        { label: t("status.machines"), value: new Set(on.map((pool) => pool.serverId)).size },
        { label: t("status.running"), value: jobs.filter((job) => job.state === "busy").length },
        {
            label: t("status.waiting"),
            value: pools.reduce((sum, pool) => sum + pool.targets.reduce((n, target) => n + target.queued, 0), 0)
        },
        {
            label: t("status.repositories"),
            value: new Set(on.flatMap((pool) => pool.targets.map((target) => target.key))).size
        }
    ];
    return (
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-3 rounded-lg bg-muted/40 p-3">
            {figures.map((figure) => (
                <div key={figure.label} className="flex min-w-0 flex-col">
                    <dt className="text-xs text-muted-foreground">{figure.label}</dt>
                    <dd className="text-lg font-medium tabular-nums">{figure.value}</dd>
                </div>
            ))}
        </dl>
    );
}

export function Slots({ pool }: { pool: RunnerPoolView }) {
    const t = useTranslations("runners");
    const busy = pool.jobs.filter((job) => job.state === "busy");
    const ready = pool.jobs.filter((job) => job.state === "idle" || job.state === "starting").length;
    return (
        <div className="flex flex-col gap-1">
            <div
                className="flex flex-wrap gap-1"
                role="img"
                aria-label={t("status.slots", { busy: busy.length, ready, max: pool.maxConcurrent })}
                title={t("status.slots", { busy: busy.length, ready, max: pool.maxConcurrent })}
            >
                {Array.from({ length: pool.maxConcurrent }, (_, index) => (
                    <span
                        key={index}
                        className={cn(
                            "h-2 w-8 rounded-sm border",
                            index < busy.length
                                ? "border-primary bg-primary"
                                : index < busy.length + ready
                                  ? "border-primary"
                                  : "border-dashed border-border"
                        )}
                    />
                ))}
            </div>
            {busy.map((job) => (
                <p key={job.id} className="text-xs">
                    <a
                        className="break-all underline"
                        href={`https://github.com/${job.target}/actions?query=is%3Ain_progress`}
                        target="_blank"
                        rel="noreferrer noopener"
                    >
                        {t("status.runningFor", { repo: job.target })}
                    </a>
                </p>
            ))}
            <p className="text-xs text-muted-foreground">
                {t(`status.${pool.isolation === "vm" ? "vmLimits" : pool.isolation === "container" ? "limits" : "noLimits"}`)}
            </p>
        </div>
    );
}
