"use client";

/**
 * The heatmap and session replay switches of a site, under the tracker's other
 * switches. Both are off until the site turns them on, and the screen says what
 * each one keeps and what it asks of the site's own visitors.
 */

import { Input, Select, Switch } from "@polaris/ui";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { TrackerOptions } from "@/lib/analytics-tracker-options";

const SAMPLES = [10, 25, 50, 100];
const RETENTIONS = [7, 14, 30, 90, 180, 365];
/** Megabytes one site's recordings may hold. */
const CAPS = [512, 1024, 2048, 5120, 10_240, 20_480];

/** A list typed as `/pricing, /blog/*`, as the paths it names. */
export function readPaths(text: string): string[] {
    return text
        .split(/[,\n]/)
        .map((path) => path.trim())
        .filter(Boolean)
        .slice(0, 50);
}

function Row({ checked, disabled, label, hint, onChange }: { checked: boolean; disabled: boolean; label: string; hint: string; onChange: (next: boolean) => void }) {
    return (
        <label className="flex min-w-0 items-start gap-2 text-sm">
            <Switch checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
            <span className="flex min-w-0 flex-col">
                <span className="font-medium">{label}</span>
                <span className="text-xs text-muted-foreground">{hint}</span>
            </span>
        </label>
    );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{label}</span>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </label>
    );
}

export function RecordingOptions({
    options,
    disabled,
    onChange
}: {
    options: TrackerOptions;
    disabled: boolean;
    onChange: (patch: Partial<TrackerOptions>) => void;
}) {
    const t = useTranslations("analytics");
    const [paths, setPaths] = useState(options.heatmapPaths.join(", "));
    useEffect(() => setPaths(options.heatmapPaths.join(", ")), [options.heatmapPaths]);
    const caps = CAPS.includes(options.replayCapMb) ? CAPS : [...CAPS, options.replayCapMb].sort((a, b) => a - b);

    return (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
                <Row
                    checked={options.heatmaps}
                    disabled={disabled}
                    label={t("trackerOptions.heatmaps")}
                    hint={t("trackerOptions.heatmapsHint")}
                    onChange={(heatmaps) => onChange({ heatmaps })}
                />
                <Row
                    checked={options.replay}
                    disabled={disabled}
                    label={t("trackerOptions.replay")}
                    hint={t("trackerOptions.replayHint")}
                    onChange={(replay) => onChange({ replay })}
                />
            </div>
            {options.heatmaps ? (
                <div className="grid gap-3 sm:grid-cols-2">
                    <Row
                        checked={options.heatmapMoves}
                        disabled={disabled}
                        label={t("trackerOptions.heatmapMoves")}
                        hint={t("trackerOptions.heatmapMovesHint")}
                        onChange={(heatmapMoves) => onChange({ heatmapMoves })}
                    />
                    <Field label={t("trackerOptions.heatmapPaths")} hint={t("trackerOptions.heatmapPathsHint")}>
                        <Input
                            value={paths}
                            disabled={disabled}
                            placeholder={t("trackerOptions.heatmapPathsPlaceholder")}
                            onChange={(event) => setPaths(event.target.value)}
                            onBlur={() => onChange({ heatmapPaths: readPaths(paths) })}
                        />
                    </Field>
                </div>
            ) : null}
            {options.replay ? (
                <div className="grid gap-3 sm:grid-cols-2">
                    <Row
                        checked={options.replayMaskText}
                        disabled={disabled}
                        label={t("trackerOptions.replayMaskText")}
                        hint={t("trackerOptions.replayMaskTextHint")}
                        onChange={(replayMaskText) => onChange({ replayMaskText })}
                    />
                    <Field label={t("trackerOptions.replaySample")}>
                        <Select
                            value={String(options.replaySample)}
                            disabled={disabled}
                            aria-label={t("trackerOptions.replaySample")}
                            className="h-8"
                            options={SAMPLES.map((value) => ({ value: String(value), label: `${value}%` }))}
                            onValueChange={(value) => onChange({ replaySample: Number(value) })}
                        />
                    </Field>
                    <Field label={t("trackerOptions.replayRetention")}>
                        <Select
                            value={String(options.replayRetentionDays)}
                            disabled={disabled}
                            aria-label={t("trackerOptions.replayRetention")}
                            className="h-8"
                            options={RETENTIONS.map((value) => ({ value: String(value), label: t("trackerOptions.days", { days: String(value) }) }))}
                            onValueChange={(value) => onChange({ replayRetentionDays: Number(value) })}
                        />
                    </Field>
                    <Field label={t("trackerOptions.replayCap")}>
                        <Select
                            value={String(options.replayCapMb)}
                            disabled={disabled}
                            aria-label={t("trackerOptions.replayCap")}
                            className="h-8"
                            options={caps.map((value) => ({ value: String(value), label: value >= 1024 ? `${value / 1024} GB` : `${value} MB` }))}
                            onValueChange={(value) => onChange({ replayCapMb: Number(value) })}
                        />
                    </Field>
                </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("trackerOptions.recordingNote")}</p>
        </div>
    );
}
