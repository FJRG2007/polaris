"use client";

/** The most CPU and memory a service's builds may take. Empty is no limit of its own. */

import { Input } from "@polaris/ui";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { resourceLimitsSchema, type ResourceLimitsInput } from "@polaris/core";
import { buildLimitsAction, setBuildLimitsAction } from "./build-limits-actions";
import { CardError, CardSkeleton, SaveBar, SettingsCard, useSavedFlash } from "./settings-kit";

interface Draft {
    readonly cpus: string;
    readonly memoryMb: string;
}

const draftOf = (limits: ResourceLimitsInput): Draft => ({
    cpus: limits.cpus === null ? "" : String(limits.cpus),
    memoryMb: limits.memoryMb === null ? "" : String(limits.memoryMb)
});

const limitsOf = (draft: Draft): ResourceLimitsInput => ({
    cpus: draft.cpus.trim() ? Number(draft.cpus) : null,
    memoryMb: draft.memoryMb.trim() ? Number(draft.memoryMb) : null
});

export function BuildLimitsCard({
    applicationId,
    canConfigure
}: {
    applicationId: string;
    canConfigure: boolean;
}) {
    const t = useTranslations("deployService");
    const [saved, setSaved] = useState<ResourceLimitsInput | null>(null);
    const [draft, setDraft] = useState<Draft>({ cpus: "", memoryMb: "" });
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [justSaved, markSaved] = useSavedFlash();

    const load = () => {
        setLoadError(null);
        void buildLimitsAction(applicationId).then((result) => {
            if (result.error || !result.limits) return setLoadError(result.error ?? "");
            setSaved(result.limits);
            setDraft(draftOf(result.limits));
        });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(load, [applicationId]);

    const title = t("buildLimits.title");
    if (loadError !== null)
        return <CardError entry="buildLimits" title={title} message={loadError} onRetry={load} />;
    if (!saved) return <CardSkeleton entry="buildLimits" title={title} rows={1} />;

    const next = limitsOf(draft);
    const checked = resourceLimitsSchema.safeParse(next);
    const wrong = new Set(checked.success ? [] : checked.error.issues.map((issue) => issue.path[0]));
    const save = () =>
        startTransition(async () => {
            setError(null);
            const result = await setBuildLimitsAction(applicationId, next);
            if (result.error) return setError(result.error);
            setSaved(next);
            markSaved();
        });

    return (
        <SettingsCard
            entry="buildLimits"
            title={title}
            description={t("buildLimits.description")}
            footer={
                canConfigure ? (
                    <SaveBar
                        dirty={next.cpus !== saved.cpus || next.memoryMb !== saved.memoryMb}
                        pending={pending}
                        justSaved={justSaved}
                        invalid={
                            wrong.has("cpus")
                                ? t("buildLimits.cpusRange")
                                : wrong.has("memoryMb")
                                  ? t("buildLimits.memoryRange")
                                  : null
                        }
                        error={error}
                        onSave={save}
                        onDiscard={() => setDraft(draftOf(saved))}
                    />
                ) : undefined
            }
        >
            <fieldset disabled={!canConfigure} className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("scaling.cpus")}</span>
                    <Input
                        type="number"
                        min={0.05}
                        step={0.05}
                        value={draft.cpus}
                        onChange={(event) => setDraft({ ...draft, cpus: event.target.value })}
                        placeholder={t("scaling.noLimit")}
                        aria-invalid={wrong.has("cpus") ? true : undefined}
                        className="w-28"
                    />
                </label>
                <label className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">{t("scaling.memory")}</span>
                    <Input
                        type="number"
                        min={16}
                        step={64}
                        value={draft.memoryMb}
                        onChange={(event) => setDraft({ ...draft, memoryMb: event.target.value })}
                        placeholder={t("scaling.noLimit")}
                        aria-invalid={wrong.has("memoryMb") ? true : undefined}
                        className="w-28"
                    />
                </label>
            </fieldset>
        </SettingsCard>
    );
}
