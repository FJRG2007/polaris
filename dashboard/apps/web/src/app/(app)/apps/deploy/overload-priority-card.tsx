"use client";

/**
 * Whether this service may be restarted when its server is about to run out of
 * memory. Saved as it is picked, and put back if the save is refused.
 */

import { Select } from "@polaris/ui";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { OVERLOAD_PRIORITIES, type OverloadPriority } from "@/lib/overload-guard/report";
import { CardError, CardSkeleton, SettingsCard } from "./settings-kit";
import { overloadPriorityAction, setOverloadPriorityAction } from "./deploy-behaviour-actions";

export function OverloadPriorityCard({
    applicationId,
    canConfigure
}: {
    applicationId: string;
    canConfigure: boolean;
}) {
    const t = useTranslations("deployService");
    const [priority, setPriority] = useState<OverloadPriority | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState("");

    const load = () => {
        setLoadError(null);
        void overloadPriorityAction(applicationId)
            .then((result) => {
                if (result.priority) setPriority(result.priority);
                else setLoadError(result.error ?? "");
            })
            .catch(() => setLoadError(""));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, [applicationId]);

    const title = t("overload.title");
    if (loadError !== null)
        return (
            <CardError entry="overloadPriority" title={title} message={loadError} onRetry={load} />
        );
    if (!priority) return <CardSkeleton entry="overloadPriority" title={title} rows={1} />;

    async function pick(next: OverloadPriority) {
        const before = priority;
        setError("");
        setPriority(next);
        const result = await setOverloadPriorityAction(applicationId, next).catch(() => ({
            error: t("overload.saveFailed")
        }));
        if (result.error) {
            setPriority(before);
            setError(result.error);
        }
    }

    return (
        <SettingsCard
            entry="overloadPriority"
            title={title}
            description={t(`overload.hint.${priority}`)}
        >
            <div className="flex min-w-0 flex-col gap-1 sm:max-w-xs">
                <Select
                    value={priority}
                    disabled={!canConfigure}
                    onValueChange={(value) => void pick(value as OverloadPriority)}
                    options={OVERLOAD_PRIORITIES.map((value) => ({
                        value,
                        label: t(`overload.option.${value}`)
                    }))}
                    aria-label={title}
                />
                {error ? <p className="text-sm text-danger">{error}</p> : null}
            </div>
        </SettingsCard>
    );
}
