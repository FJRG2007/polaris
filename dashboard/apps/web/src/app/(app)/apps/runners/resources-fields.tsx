"use client";

/** The resource settings of a pool, shared by the new-pool form and the one that
 *  changes an existing pool. */

import { Input, Select, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    RUNNER_PRIORITIES,
    runnerResourcesSchema,
    type RunnerContainerLimits,
    type RunnerResources
} from "@polaris/core";

/** The fields as typed; an empty limit is decided from the machine. */
export interface ResourceDraft {
    priority: RunnerResources["priority"];
    cpus: string;
    memoryMb: string;
    pauseWhenBusy: boolean;
    busyLoadPercent: string;
    freeMemoryPercent: string;
}

export function resourceDraft(stored: RunnerResources = runnerResourcesSchema.parse({})): ResourceDraft {
    return {
        priority: stored.priority,
        cpus: stored.cpus === null ? "" : String(stored.cpus),
        memoryMb: stored.memoryMb === null ? "" : String(stored.memoryMb),
        pauseWhenBusy: stored.pauseWhenBusy,
        busyLoadPercent: String(stored.busyLoadPercent),
        freeMemoryPercent: String(stored.freeMemoryPercent)
    };
}

/** What the schema is given. */
export function toResources(draft: ResourceDraft) {
    const limit = (value: string): string | null => (value.trim() === "" ? null : value.trim());
    return { ...draft, cpus: limit(draft.cpus), memoryMb: limit(draft.memoryMb) };
}

export function ResourceFields({
    draft,
    onChange,
    automatic
}: {
    draft: ResourceDraft;
    onChange: (next: ResourceDraft) => void;
    /** What the machine would give each runner, once it has answered. */
    automatic?: RunnerContainerLimits | null;
}) {
    const t = useTranslations("runners");
    const parsed = runnerResourcesSchema.safeParse(toResources(draft));
    const invalid = new Set(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path[0]));
    const set = (patch: Partial<ResourceDraft>) => onChange({ ...draft, ...patch });

    const field = (
        key: "cpus" | "memoryMb" | "busyLoadPercent" | "freeMemoryPercent",
        placeholder?: string
    ) => (
        <label className="flex min-w-0 flex-1 basis-32 flex-col gap-1">
            {t(`resources.${key}`)}
            <Input
                type="number"
                inputMode="numeric"
                value={draft[key]}
                placeholder={placeholder}
                aria-invalid={invalid.has(key)}
                onChange={(event) => set({ [key]: event.target.value })}
            />
            {invalid.has(key) ? <span className="text-xs text-danger">{t("dialog.checkValue")}</span> : null}
        </label>
    );
    const auto = (value: number | undefined): string =>
        value === undefined ? t("resources.auto") : t("resources.autoValue", { value: String(value) });

    return (
        <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-2 font-medium">{t("resources.title")}</legend>
            <label className="flex flex-col gap-1">
                {t("resources.priority")}
                <Select
                    value={draft.priority}
                    onValueChange={(value) => set({ priority: value as RunnerResources["priority"] })}
                    options={RUNNER_PRIORITIES.map((value) => ({ value, label: t(`resources.${value}`) }))}
                />
                <span className="text-xs text-muted-foreground">{t(`resources.${draft.priority}Hint`)}</span>
            </label>
            <div className="flex flex-wrap gap-2">
                {field("cpus", auto(automatic?.cpus))}
                {field("memoryMb", auto(automatic?.memoryMb))}
            </div>
            <label className="flex items-center justify-between gap-3">
                <span className="min-w-0">{t("resources.pause")}</span>
                <Switch
                    checked={draft.pauseWhenBusy}
                    onChange={(pauseWhenBusy) => set({ pauseWhenBusy })}
                />
            </label>
            {draft.pauseWhenBusy ? (
                <div className="flex flex-wrap gap-2">
                    {field("busyLoadPercent")}
                    {field("freeMemoryPercent")}
                </div>
            ) : null}
        </fieldset>
    );
}
