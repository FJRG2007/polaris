"use client";

/** How the reader's diffs are shaped, and the model that writes summaries. */

import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DiffSettings } from "@/lib/review-boards/diff/shape";
import { Button, Dialog, DialogContent, DialogTitle, Input, Select, Skeleton, Switch } from "@polaris/ui";
import {
    readDiffSettingsAction,
    saveDiffSettingsAction,
    summaryModelsAction,
    testSummaryAction
} from "@/app/(app)/polar/reviews/actions";

const TOGGLES = ["context", "testBodies", "deletedBodies", "removedRuns"] as const;

export function DiffSettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
    const t = useTranslations("polar");
    const [settings, setSettings] = useState<DiffSettings | null>(null);
    const [models, setModels] = useState<{ provider: string; model: string; name: string }[]>([]);
    const [note, setNote] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        void readDiffSettingsAction().then(setSettings);
        void summaryModelsAction().then(setModels);
    }, []);

    const update = (patch: Partial<DiffSettings>) => setSettings((now) => (now ? { ...now, ...patch } : now));
    const row = (label: string, checked: boolean, onChange: (value: boolean) => void) => (
        <label key={label} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0">{label}</span>
            <Switch checked={checked} onChange={onChange} aria-label={label} />
        </label>
    );
    const tag = (name: "generated" | "vendored", on: boolean) =>
        update({
            hiddenTags: on ? [...(settings?.hiddenTags ?? []), name] : (settings?.hiddenTags ?? []).filter((x) => x !== name)
        });

    return (
        <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
            <DialogContent className="max-h-[85dvh] overflow-y-auto overscroll-contain">
                <DialogTitle>{t("reviews.settings.title")}</DialogTitle>
                {!settings ? (
                    <Skeleton className="h-48" />
                ) : (
                    <div className="flex flex-col gap-3">
                        {TOGGLES.map((key) => row(t(`reviews.settings.${key}`), settings[key], (value) => update({ [key]: value })))}
                        {row(t("reviews.settings.hideGenerated"), settings.hiddenTags.includes("generated"), (on) => tag("generated", on))}
                        {row(t("reviews.settings.hideVendored"), settings.hiddenTags.includes("vendored"), (on) => tag("vendored", on))}
                        {row(t("reviews.settings.hideDeleted"), settings.hideDeleted, (value) => update({ hideDeleted: value }))}

                        <p className="mt-2 text-sm font-medium">{t("reviews.settings.rules")}</p>
                        <p className="text-xs text-muted-foreground">{t("reviews.settings.rulesHint")}</p>
                        {settings.pathRules.map((rule, index) => {
                            const change = (patch: Partial<typeof rule>) =>
                                update({ pathRules: settings.pathRules.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
                            return (
                                <div key={index} className="flex flex-wrap items-center gap-2">
                                    <Input
                                        value={rule.pattern}
                                        aria-label={t("reviews.settings.pattern")}
                                        placeholder="**/*.snap"
                                        className="min-w-0 flex-1 font-mono"
                                        onChange={(event) => change({ pattern: event.target.value })}
                                    />
                                    <Select
                                        value={rule.action}
                                        aria-label={t("reviews.settings.action")}
                                        className="w-44"
                                        onValueChange={(value) => change({ action: value as typeof rule.action })}
                                        options={[
                                            { value: "show", label: t("reviews.settings.show") },
                                            { value: "hide", label: t("reviews.settings.hide") },
                                            { value: "generated", label: t("reviews.settings.asGenerated") },
                                            { value: "vendored", label: t("reviews.settings.asVendored") }
                                        ]}
                                    />
                                    <Button
                                        size="xs"
                                        variant="ghost"
                                        aria-label={t("reviews.settings.removeRule")}
                                        onClick={() => update({ pathRules: settings.pathRules.filter((_, i) => i !== index) })}
                                    >
                                        <Trash2 />
                                    </Button>
                                </div>
                            );
                        })}
                        <Button
                            size="sm"
                            variant="outline"
                            className="self-start"
                            onClick={() => update({ pathRules: [...settings.pathRules, { pattern: "", action: "hide" }] })}
                        >
                            {t("reviews.settings.addRule")}
                        </Button>

                        {row(t("reviews.settings.summaries"), settings.summaries.enabled, (enabled) =>
                            update({ summaries: { ...settings.summaries, enabled } })
                        )}
                        <p className="text-xs text-muted-foreground">{t("reviews.settings.summariesHint")}</p>
                        {settings.summaries.enabled ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <Select
                                    value={settings.summaries.model ? `${settings.summaries.provider}\n${settings.summaries.model}` : ""}
                                    aria-label={t("reviews.settings.model")}
                                    placeholder={t("reviews.settings.pickModel")}
                                    className="min-w-0 flex-1"
                                    searchable
                                    onValueChange={(value) => {
                                        const [provider = "", model = ""] = value.split("\n");
                                        update({ summaries: { ...settings.summaries, provider, model } });
                                    }}
                                    options={models.map((m) => ({ value: `${m.provider}\n${m.model}`, label: m.name }))}
                                />
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy || !settings.summaries.model}
                                    onClick={async () => {
                                        setBusy(true);
                                        const result = await testSummaryAction(settings.summaries.provider, settings.summaries.model);
                                        setBusy(false);
                                        setNote(result.ok ? t("reviews.settings.testOk", { text: result.value }) : result.error);
                                    }}
                                >
                                    {t("reviews.settings.test")}
                                </Button>
                            </div>
                        ) : null}
                        {note ? <p className="whitespace-pre-wrap text-xs text-muted-foreground">{note}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button variant="ghost" onClick={onClose}>
                                {t("reviews.cancel")}
                            </Button>
                            <Button
                                disabled={busy}
                                onClick={async () => {
                                    setBusy(true);
                                    const result = await saveDiffSettingsAction({
                                        ...settings,
                                        pathRules: settings.pathRules.filter((rule) => rule.pattern.trim())
                                    });
                                    setBusy(false);
                                    if (!result.ok) return setNote(result.error);
                                    onSaved();
                                    onClose();
                                }}
                            >
                                {t("reviews.save")}
                            </Button>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
