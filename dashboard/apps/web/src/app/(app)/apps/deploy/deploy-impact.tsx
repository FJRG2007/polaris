"use client";

/**
 * Whether a release made anything worse: errors, response time and use of the machine,
 * before its deploy and since it went live.
 */

import { cn, Skeleton } from "@polaris/ui";
import { useCallback } from "react";
import * as polls from "./deploy-polls";
import { formatBytes } from "@polaris/core";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useLiveRead } from "@/components/use-live-resource";
import { useDisplayFormat } from "@/components/display-format";
import type { ImpactConcern, ImpactSide } from "@/lib/deploy/impact";
import { useTranslations } from "@/components/i18n/i18n-provider";

const EVERY_MS = 60_000;

export function DeployImpactCard({ deploymentId }: { deploymentId: string }) {
    const t = useTranslations("deployService");
    const format = useDisplayFormat();
    const { data, error } = useLiveRead({
        load: useCallback((signal: AbortSignal) => polls.deployImpact(deploymentId, signal), [deploymentId]),
        cacheKey: `deploy.impact.${deploymentId}`,
        intervalMs: EVERY_MS
    });
    if (!data) return error ? null : <Skeleton className="mt-3 h-40 w-full" />;
    const impact = data.impact;
    if (!impact) return null;

    const decimals = (value: number) => format.number(value, { maximumFractionDigits: 1 });
    const rows: {
        key: "requests" | "errors" | "slowest" | "cpu" | "memory";
        concern?: ImpactConcern;
        value: (side: ImpactSide) => string | null;
    }[] = [
        { key: "requests", value: (side) => side.perMinute === null ? null : decimals(side.perMinute) },
        { key: "errors", concern: "errors", value: (side) => side.errorRate === null ? null : `${decimals(side.errorRate)}%` },
        { key: "slowest", concern: "slower", value: (side) => side.p95Ms === null ? null : `${format.number(Math.round(side.p95Ms))} ms` },
        { key: "cpu", concern: "cpu", value: (side) => side.cpuPercent === null ? null : `${decimals(side.cpuPercent)}%` },
        { key: "memory", concern: "memory", value: (side) => side.memoryBytes === null ? null : formatBytes(Math.round(side.memoryBytes)) }
    ];
    const { before, after } = impact;
    const worse = impact.concerns.length > 0;

    return (
        <section className="mt-3 flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className="font-medium">{t("impact.title")}</h3>
                {impact.ready && (
                    <span className="text-xs text-muted-foreground">
                        {t("impact.span", { minutes: impact.minutes })}
                    </span>
                )}
            </div>
            {!before || !after ? (
                <p className="text-muted-foreground">{t("impact.early")}</p>
            ) : (
                <>
                    <p className="flex items-start gap-2">
                        {worse ? (
                            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                        ) : (
                            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                        )}
                        <span className="min-w-0">
                            {worse
                                ? impact.concerns.map((concern) => t(`impact.concern.${concern}`)).join(" ")
                                : t("impact.fine")}
                        </span>
                    </p>
                    <table className="w-full table-fixed">
                        <thead>
                            <tr className="text-xs text-muted-foreground">
                                <th scope="col" className="w-2/5 py-1 text-start font-normal">
                                    <span className="sr-only">{t("impact.measure")}</span>
                                </th>
                                <th scope="col" className="py-1 text-end font-normal">{t("impact.before")}</th>
                                <th scope="col" className="py-1 text-end font-normal">{t("impact.after")}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border tabular-nums">
                            {rows.map((row) => (
                                <tr key={row.key}>
                                    <th scope="row" className="py-1.5 pe-2 text-start font-normal text-muted-foreground">
                                        {t(`impact.row.${row.key}`)}
                                    </th>
                                    <td className="py-1.5 text-end">{row.value(before) ?? "-"}</td>
                                    <td
                                        className={cn(
                                            "py-1.5 text-end",
                                            row.concern && impact.concerns.includes(row.concern) && "font-medium text-warning"
                                        )}
                                    >
                                        {row.value(after) ?? "-"}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {impact.newErrors !== null && impact.newErrors > 0 && (
                        <p className="text-warning">{t("impact.newErrors", { count: impact.newErrors })}</p>
                    )}
                </>
            )}
        </section>
    );
}
