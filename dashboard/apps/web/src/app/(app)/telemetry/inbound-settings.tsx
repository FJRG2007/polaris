"use client";

/** What a project turns away, how much it takes in a month, and what that has
 *  come to. */

import * as actions from "./actions";
import { runAction } from "@/lib/run-action";
import { DROP_REASONS } from "@/lib/telemetry/drop-reasons";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, Checkbox, Input, Skeleton, Textarea } from "@polaris/ui";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

const LISTS = ["messages", "releases", "browsers"] as const;

interface Draft {
    messages: string;
    releases: string;
    browsers: string;
    extensionNoise: boolean;
    quota: string;
}

function draftOf(settings: actions.InboundSettings): Draft {
    return {
        messages: settings.filters.messages.join("\n"),
        releases: settings.filters.releases.join("\n"),
        browsers: settings.filters.browsers.join("\n"),
        extensionNoise: settings.filters.extensionNoise,
        quota: settings.monthlyQuota ? String(settings.monthlyQuota) : ""
    };
}

const lines = (text: string): string[] =>
    text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

export function InboundView({ projectId }: { projectId: string }) {
    const t = useTranslations("telemetry");
    const locale = useLocale();
    const [settings, setSettings] = useState<actions.InboundSettings | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        const result = await runAction(() => actions.inboundSettingsAction({ projectId }), setError);
        if (result?.error) setError(result.error);
        if (!result?.settings) return;
        setSettings(result.settings);
        setDraft(draftOf(result.settings));
    }, [projectId]);

    useEffect(() => {
        setSettings(null);
        setDraft(null);
        void load();
    }, [load]);

    if (!settings || !draft) {
        return error ? (
            <p role="alert" className="text-sm text-danger">
                {error}
            </p>
        ) : (
            <div className="flex flex-col gap-3" aria-busy="true">
                <Skeleton className="h-8 w-72 max-w-full" />
                <Skeleton className="h-40 w-full" />
            </div>
        );
    }

    const quota = draft.quota.trim() === "" ? null : Number(draft.quota);
    const quotaValid = quota === null || (Number.isInteger(quota) && quota > 0 && quota <= 2_000_000_000);
    const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(settings));
    const number = new Intl.NumberFormat(locale);
    const dropped = DROP_REASONS.filter((reason) => settings.usage.dropped[reason]);

    const save = async (event: FormEvent) => {
        event.preventDefault();
        setSaving(true);
        const result = await runAction(
            () =>
                actions.saveInboundSettingsAction({
                    projectId,
                    monthlyQuota: quota,
                    filters: {
                        messages: lines(draft.messages),
                        releases: lines(draft.releases),
                        browsers: lines(draft.browsers),
                        extensionNoise: draft.extensionNoise
                    }
                }),
            setError
        );
        setSaving(false);
        if (!result) return;
        setError(result.error ?? "");
        if (!result.error) await load();
    };

    return (
        <div className="flex max-w-2xl flex-col gap-6">
            <section className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <p className="text-sm font-medium tabular-nums">
                    {settings.monthlyQuota
                        ? t("inbound.used", {
                              used: number.format(settings.usage.accepted),
                              quota: number.format(settings.monthlyQuota)
                          })
                        : t("inbound.usedNoQuota", { used: number.format(settings.usage.accepted) })}
                </p>
                {settings.monthlyQuota && (
                    <progress
                        className="h-1.5 w-full overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
                        max={settings.monthlyQuota}
                        value={Math.min(settings.usage.accepted, settings.monthlyQuota)}
                    />
                )}
                <p className="text-xs text-muted-foreground">{t("inbound.dropped")}</p>
                {dropped.length === 0 ? (
                    <p className="text-xs">{t("inbound.nothingDropped")}</p>
                ) : (
                    <ul className="flex flex-col gap-1 text-xs">
                        {dropped.map((reason) => (
                            <li key={reason} className="flex justify-between gap-3">
                                <span className="min-w-0">{t(`inbound.reasons.${reason}`)}</span>
                                <span className="tabular-nums">{number.format(settings.usage.dropped[reason] ?? 0)}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <form className="flex flex-col gap-4" onSubmit={save}>
                {LISTS.map((list) => (
                    <label key={list} className="flex flex-col gap-1 text-sm">
                        {t(`inbound.${list}`)}
                        <Textarea
                            rows={3}
                            className="font-mono text-xs"
                            value={draft[list]}
                            onChange={(change) => setDraft({ ...draft, [list]: change.target.value })}
                        />
                    </label>
                ))}
                <p className="-mt-2 text-xs text-muted-foreground">{t("inbound.patterns")}</p>
                <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                        checked={draft.extensionNoise}
                        onChange={(change) => setDraft({ ...draft, extensionNoise: change.target.checked })}
                    />
                    {t("inbound.extension")}
                </label>
                <label className="flex flex-col gap-1 text-sm">
                    {t("inbound.quota")}
                    <Input
                        inputMode="numeric"
                        className="w-48"
                        value={draft.quota}
                        aria-invalid={!quotaValid}
                        placeholder={t("inbound.noQuota")}
                        onChange={(change) => setDraft({ ...draft, quota: change.target.value.replace(/\D/g, "") })}
                    />
                </label>
                <div className="flex items-center gap-3">
                    <Button type="submit" size="sm" disabled={!dirty || !quotaValid || saving}>
                        {t("inbound.save")}
                    </Button>
                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                </div>
            </form>
        </div>
    );
}
