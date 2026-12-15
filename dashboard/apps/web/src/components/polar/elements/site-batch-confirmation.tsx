"use client";

/**
 * One question for several page reads waiting at once: "Allow reading these
 * 5 sites?", answered for all of them together, instead of a card each.
 */

import { Button } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function SiteBatchConfirmation({
    sites,
    onAll,
    onAlways,
    onDeny
}: {
    sites: readonly string[];
    onAll: () => void;
    /** Absent when the administrator's cap keeps no trusted site. */
    onAlways?: () => void;
    onDeny: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <div
            role="alertdialog"
            aria-label={t("approval.label")}
            className="w-full space-y-2 rounded-lg border border-border bg-card p-3 text-sm"
        >
            <p className="font-medium text-foreground">
                {t("approval.batchQuestion", { count: sites.length })}
            </p>
            <ul className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
                {sites.map((site) => (
                    <li key={site} className="min-w-0 truncate" title={site}>
                        {site}
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={onDeny}>
                    {t("approval.batchDeny")}
                </Button>
                {onAlways ? (
                    <Button type="button" variant="outline" size="sm" onClick={onAlways}>
                        {t("approval.batchAlways")}
                    </Button>
                ) : null}
                <Button type="button" variant="primary" size="sm" autoFocus onClick={onAll}>
                    {t("approval.batchAll")}
                </Button>
            </div>
        </div>
    );
}
