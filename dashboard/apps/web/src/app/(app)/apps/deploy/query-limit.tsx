"use client";

/**
 * How long a query may run on a database before it is stopped. Saved as it is
 * picked, without a restart, and put back if the save is refused.
 */

import { useState } from "react";
import { Select } from "@polaris/ui";
import { QUERY_LIMITS } from "@polaris/core";
import { setQueryLimitAction } from "./database-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function QueryLimitField({
    databaseId,
    seconds,
    manage
}: {
    databaseId: string;
    seconds: number;
    manage: boolean;
}) {
    const t = useTranslations("deployData");
    const [limit, setLimit] = useState(seconds);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    /** One set by hand stays on the list, or the field would show none. */
    const offered = [...new Set<number>([...QUERY_LIMITS, limit])].sort((a, b) => a - b);
    const label = (value: number) => {
        if (value === 0) return t("database.tuning.queryLimit.none");
        if (value % 3600 === 0) return t("database.tuning.queryLimit.hours", { count: value / 3600 });
        return value % 60 === 0
            ? t("database.tuning.queryLimit.minutes", { count: value / 60 })
            : t("database.tuning.queryLimit.seconds", { count: value });
    };

    async function pick(next: number) {
        const before = limit;
        setError(null);
        setLimit(next);
        setSaving(true);
        const result = await setQueryLimitAction(databaseId, next).catch(() => ({
            error: t("database.tuning.queryLimit.failed")
        }));
        setSaving(false);
        if (result.error) {
            setLimit(before);
            setError(result.error);
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <div>
                <h3 className="text-sm font-medium">{t("database.tuning.queryLimit.title")}</h3>
                <p className="text-xs text-muted-foreground">
                    {t("database.tuning.queryLimit.hint")}
                </p>
            </div>
            <div className="sm:max-w-xs">
                <Select
                    value={String(limit)}
                    disabled={!manage || saving}
                    onValueChange={(value) => void pick(Number(value))}
                    options={offered.map((value) => ({
                        value: String(value),
                        label: label(value)
                    }))}
                    aria-label={t("database.tuning.queryLimit.title")}
                />
            </div>
            {error ? <p className="text-sm text-danger">{error}</p> : null}
        </div>
    );
}
