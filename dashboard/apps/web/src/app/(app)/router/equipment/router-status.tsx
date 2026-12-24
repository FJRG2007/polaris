"use client";

/** The router's headline figures: model, version, uptime, CPU and memory. */

import { formatBytes } from "@polaris/core";
import { Clock, Cpu, MemoryStick, Router, Tag, type LucideIcon } from "lucide-react";
import type { RosStatus } from "@/lib/router/equipment/routeros";
import type { useTranslations } from "@/components/i18n/i18n-provider";

type Translate = ReturnType<typeof useTranslations>;

function Stat({
    icon: Icon,
    label,
    value,
    percent
}: {
    icon: LucideIcon;
    label: string;
    value: string;
    /** Fills a thin bar under the value, for a load. */
    percent?: number | null;
}) {
    return (
        <div className="flex min-w-0 items-center gap-2.5 px-3 py-2">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-xs text-muted-foreground">{label}</span>
                <span className="truncate text-sm font-medium tabular-nums" title={value}>
                    {value || "-"}
                </span>
                {percent != null ? (
                    <span aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                        <span
                            className="block h-full rounded-full bg-primary"
                            style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                        />
                    </span>
                ) : null}
            </div>
        </div>
    );
}

export function RouterStatusView({ status, t }: { status: RosStatus; t: Translate }) {
    const memory =
        status.memoryUsed !== null && status.memoryTotal
            ? `${formatBytes(status.memoryUsed)} / ${formatBytes(status.memoryTotal)}`
            : "";
    const memoryPercent =
        status.memoryUsed !== null && status.memoryTotal
            ? (status.memoryUsed / status.memoryTotal) * 100
            : null;
    return (
        <div className="grid min-w-0 grid-cols-2 divide-border rounded-md border border-border bg-background sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:rtl:divide-x-reverse">
            <Stat icon={Router} label={t("equipment.model")} value={status.board} />
            <Stat icon={Tag} label={t("equipment.version")} value={status.version} />
            <Stat icon={Clock} label={t("equipment.uptime")} value={status.uptime} />
            <Stat
                icon={Cpu}
                label={t("equipment.cpu")}
                value={status.cpuLoad === null ? "" : `${status.cpuLoad}%`}
                percent={status.cpuLoad}
            />
            <Stat
                icon={MemoryStick}
                label={t("equipment.memory")}
                value={memory}
                percent={memoryPercent}
            />
        </div>
    );
}
