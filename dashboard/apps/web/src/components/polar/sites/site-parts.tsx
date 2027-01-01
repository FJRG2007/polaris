"use client";

import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";

const REFUSALS: Record<string, NamespaceKey<"polar">> = {
    no_model: "sites.errors.noModel",
    limit: "sites.errors.limit",
    rate_limited: "sites.errors.rateLimited",
    too_many: "sites.errors.tooMany",
    not_found: "sites.errors.notFound",
    not_remixable: "sites.errors.notRemixable",
    no_deploy: "sites.errors.noDeploy",
    busy: "sites.errors.busy"
};

export function siteRefusalKey(error: string | undefined): NamespaceKey<"polar"> {
    return (error && REFUSALS[error]) || "sites.errors.failed";
}

/** The total, and a bar a day for the last days anybody opened it. */
export function SiteVisits({
    total,
    days
}: {
    total: number;
    days: readonly { day: string; visits: number }[];
}) {
    const t = useTranslations("polar");
    const most = Math.max(1, ...days.map((row) => row.visits));
    return (
        <section className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">{t("sites.visits", { count: total })}</h3>
            {days.length > 0 ? (
                <div className="flex h-12 items-end gap-px">
                    {days.map((row) => (
                        <div
                            key={row.day}
                            className="min-w-0 max-w-6 flex-1 rounded-sm bg-primary/60"
                            style={{ height: `${Math.max(8, (row.visits / most) * 100)}%` }}
                            title={`${row.day}: ${row.visits}`}
                        />
                    ))}
                </div>
            ) : null}
        </section>
    );
}
