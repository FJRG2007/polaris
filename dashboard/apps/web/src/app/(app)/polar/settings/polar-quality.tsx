"use client";

/**
 * Polar's model-quality settings: prompt compression for chat and for the
 * compatible API, and the person's Fusion panels - which models answer
 * together, who judges, and how. Nothing here is needed for either to work:
 * compression is off, and Fusion picks its own panel, until changed.
 */

import { useMemo, useState, useTransition } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { saveQuality } from "./quality-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { COMPRESS_MODES, type CompressMode } from "@/lib/polar/quality/compress";
import { FUSION_PANEL_LEAST, FUSION_PANEL_MOST, FUSION_STRATEGIES, type FusionStrategy } from "@/lib/polar/quality/fusion";
import {
    FUSION_PRESETS_MOST,
    qualitySettingsSchema,
    type FusionMemberRef,
    type FusionPreset,
    type QualitySettings
} from "@/lib/polar/quality/settings-shared";
import { Button, Card, CardBody, cn, EmptyState, Input, Select, settingType, useToast } from "@polaris/ui";

/** A model the person can put on a panel, as the picker lists it. */
export interface QualityModel {
    value: string;
    label: string;
}

/** The "Polar picks" choice in a select whose other options are models. */
const AUTO = "";

const refOf = (value: string): FusionMemberRef => {
    const slash = value.indexOf("/");
    return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
};
const valueOf = (ref: FusionMemberRef) => `${ref.provider}/${ref.model}`;

/** A name for a new panel nobody has yet. */
function freshName(taken: readonly string[]): string {
    for (let index = 1; ; index++) {
        const name = `panel-${index}`;
        if (!taken.includes(name)) return name;
    }
}

export function PolarQuality({
    initial,
    models,
    readOnly
}: {
    initial: QualitySettings;
    models: QualityModel[];
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [saved, setSaved] = useState<QualitySettings>(initial);
    const [draft, setDraft] = useState<QualitySettings>(initial);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
    const valid = useMemo(() => qualitySettingsSchema.safeParse(draft).success, [draft]);

    const modeOptions = COMPRESS_MODES.map((mode) => ({ value: mode, label: t(`gatewayQuality.compress.modes.${mode}`) }));
    const strategyOptions = FUSION_STRATEGIES.map((strategy) => ({
        value: strategy,
        label: t(`gatewayQuality.fusion.strategies.${strategy}`)
    }));
    const judgeOptions = [{ value: AUTO, label: t("gatewayQuality.fusion.judgeAuto") }, ...models];
    const defaultOptions = [
        { value: AUTO, label: t("gatewayQuality.fusion.defaultAuto") },
        ...draft.presets.map((preset) => ({ value: preset.name, label: preset.name }))
    ];

    const change = (next: Partial<QualitySettings>) => {
        setError(null);
        setDraft((before) => ({ ...before, ...next }));
    };
    const changePreset = (index: number, next: Partial<FusionPreset>) => {
        setError(null);
        setDraft((before) => {
            const presets = before.presets.map((preset, at) => (at === index ? { ...preset, ...next } : preset));
            // A renamed default keeps being the default.
            const renamed = next.name !== undefined && before.presets[index]?.name === before.defaultPreset;
            return { ...before, presets, defaultPreset: renamed ? next.name! : before.defaultPreset };
        });
    };
    const addPreset = () => {
        if (draft.presets.length >= FUSION_PRESETS_MOST) return;
        const panel = models.slice(0, FUSION_PANEL_LEAST).map((model) => refOf(model.value));
        change({
            presets: [
                ...draft.presets,
                { name: freshName(draft.presets.map((preset) => preset.name)), panel, judge: null, strategy: "synthesize" }
            ]
        });
    };
    const removePreset = (index: number) => {
        const gone = draft.presets[index]?.name;
        change({
            presets: draft.presets.filter((_, at) => at !== index),
            defaultPreset: draft.defaultPreset === gone ? null : draft.defaultPreset
        });
    };

    const save = () => {
        if (readOnly || !dirty || !valid || pending) return;
        const next = draft;
        startTransition(async () => {
            const result = await saveQuality(next);
            if (!result.ok) {
                setError(result.error);
                return;
            }
            setSaved(result.value);
            setDraft(result.value);
            toast.show({ title: t("gatewayQuality.saved") });
        });
    };

    return (
        <div className="flex min-w-0 flex-col gap-8">
            <p className={settingType.hint}>{t("gatewayQuality.intro")}</p>
            <section className="flex min-w-0 flex-col gap-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium text-foreground">{t("gatewayQuality.compress.title")}</h2>
                    <p className={settingType.hint}>{t("gatewayQuality.compress.intro")}</p>
                </div>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <CompressField
                        id="polar-compress-chat"
                        label={t("gatewayQuality.compress.chat")}
                        value={draft.compressChat}
                        options={modeOptions}
                        disabled={readOnly}
                        onChange={(mode) => change({ compressChat: mode })}
                    />
                    <CompressField
                        id="polar-compress-api"
                        label={t("gatewayQuality.compress.api")}
                        value={draft.compressApi}
                        options={modeOptions}
                        disabled={readOnly}
                        onChange={(mode) => change({ compressApi: mode })}
                        extra={t("gatewayQuality.compress.apiHint")}
                    />
                </div>
            </section>
            <section className="flex min-w-0 flex-col gap-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium text-foreground">{t("gatewayQuality.fusion.title")}</h2>
                    <p className={settingType.hint}>{t("gatewayQuality.fusion.intro")}</p>
                    <p className={settingType.hint}>
                        {t("gatewayQuality.fusion.limits", {
                            least: FUSION_PANEL_LEAST,
                            most: FUSION_PANEL_MOST,
                            presets: FUSION_PRESETS_MOST
                        })}
                    </p>
                </div>
                <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5 sm:max-w-sm")}>
                    <span className="font-medium">{t("gatewayQuality.fusion.default")}</span>
                    <Select
                        value={draft.defaultPreset ?? AUTO}
                        options={defaultOptions}
                        disabled={readOnly}
                        onValueChange={(value) => change({ defaultPreset: value === AUTO ? null : value })}
                    />
                    <span className={settingType.hint}>{t("gatewayQuality.fusion.defaultHint")}</span>
                </label>
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <h3 className={cn(settingType.body, "min-w-0 truncate font-medium")}>{t("gatewayQuality.fusion.presets")}</h3>
                    {!readOnly ? (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="shrink-0"
                            aria-disabled={draft.presets.length >= FUSION_PRESETS_MOST || models.length < FUSION_PANEL_LEAST}
                            onClick={addPreset}
                        >
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("gatewayQuality.fusion.add")}
                        </Button>
                    ) : null}
                </div>
                {draft.presets.length === 0 ? (
                    <EmptyState title={t("gatewayQuality.fusion.empty")} />
                ) : (
                    draft.presets.map((preset, index) => (
                        <PresetCard
                            key={index}
                            preset={preset}
                            models={models}
                            judgeOptions={judgeOptions}
                            strategyOptions={strategyOptions}
                            readOnly={readOnly}
                            onChange={(next) => changePreset(index, next)}
                            onRemove={() => removePreset(index)}
                        />
                    ))
                )}
            </section>
            {error ? <p className={settingType.error}>{error}</p> : null}
            {!readOnly ? (
                <div className="flex flex-wrap justify-end gap-2">
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-disabled={!dirty || pending}
                        onClick={() => {
                            setError(null);
                            setDraft(saved);
                        }}
                    >
                        {t("gatewayQuality.discard")}
                    </Button>
                    <Button type="button" size="sm" aria-disabled={!dirty || !valid || pending} onClick={save}>
                        {t("gatewayQuality.save")}
                    </Button>
                </div>
            ) : null}
        </div>
    );
}

function CompressField({
    id,
    label,
    value,
    options,
    disabled,
    onChange,
    extra
}: {
    id: string;
    label: string;
    value: CompressMode;
    options: { value: string; label: string }[];
    disabled: boolean;
    onChange: (mode: CompressMode) => void;
    extra?: string;
}) {
    const t = useTranslations("polar");
    return (
        <div className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
            <span id={`${id}-label`} className="font-medium">
                {label}
            </span>
            <Select
                id={id}
                aria-label={label}
                value={value}
                options={options}
                disabled={disabled}
                onValueChange={(next) => onChange(next as CompressMode)}
            />
            <span className={settingType.hint}>{t(`gatewayQuality.compress.hints.${value}`)}</span>
            {extra ? <span className={settingType.hint}>{extra}</span> : null}
        </div>
    );
}

function PresetCard({
    preset,
    models,
    judgeOptions,
    strategyOptions,
    readOnly,
    onChange,
    onRemove
}: {
    preset: FusionPreset;
    models: QualityModel[];
    judgeOptions: { value: string; label: string }[];
    strategyOptions: { value: string; label: string }[];
    readOnly: boolean;
    onChange: (next: Partial<FusionPreset>) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("polar");
    const setMember = (at: number, value: string) =>
        onChange({ panel: preset.panel.map((member, index) => (index === at ? refOf(value) : member)) });
    const addMember = () => {
        if (preset.panel.length >= FUSION_PANEL_MOST) return;
        const taken = new Set(preset.panel.map(valueOf));
        const next = models.find((model) => !taken.has(model.value));
        if (next) onChange({ panel: [...preset.panel, refOf(next.value)] });
    };
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayQuality.fusion.name")}</span>
                        <Input
                            value={preset.name}
                            disabled={readOnly}
                            maxLength={40}
                            onChange={(event) => onChange({ name: event.target.value.toLowerCase() })}
                        />
                        <span className={cn(settingType.hint, "min-w-0 break-words")}>
                            {t("gatewayQuality.fusion.nameHint", { name: preset.name || "..." })}
                        </span>
                    </label>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayQuality.fusion.strategy")}</span>
                        <Select
                            value={preset.strategy}
                            options={strategyOptions}
                            disabled={readOnly}
                            onValueChange={(value) => onChange({ strategy: value as FusionStrategy })}
                        />
                    </label>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayQuality.fusion.judge")}</span>
                        <Select
                            value={preset.judge ? valueOf(preset.judge) : AUTO}
                            options={judgeOptions}
                            disabled={readOnly}
                            onValueChange={(value) => onChange({ judge: value === AUTO ? null : refOf(value) })}
                        />
                    </label>
                </div>
                <div className="flex min-w-0 flex-col gap-2">
                    <span className={cn(settingType.body, "font-medium")}>{t("gatewayQuality.fusion.panel")}</span>
                    {preset.panel.map((member, index) => {
                        const label = t("gatewayQuality.fusion.member", { number: index + 1 });
                        return (
                            <div key={index} className="flex min-w-0 items-center gap-2">
                                <Select
                                    aria-label={label}
                                    className="min-w-0 flex-1"
                                    value={valueOf(member)}
                                    options={models}
                                    disabled={readOnly}
                                    onValueChange={(value) => setMember(index, value)}
                                />
                                {!readOnly ? (
                                    <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("gatewayQuality.fusion.removeMember")}
                                        title={t("gatewayQuality.fusion.removeMember")}
                                        aria-disabled={preset.panel.length <= FUSION_PANEL_LEAST}
                                        onClick={() =>
                                            preset.panel.length > FUSION_PANEL_LEAST &&
                                            onChange({ panel: preset.panel.filter((_, at) => at !== index) })
                                        }
                                    >
                                        <X className="size-4 shrink-0" aria-hidden />
                                    </Button>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
                {!readOnly ? (
                    <div className="flex flex-wrap justify-between gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-disabled={preset.panel.length >= FUSION_PANEL_MOST}
                            onClick={addMember}
                        >
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("gatewayQuality.fusion.addMember")}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
                            <Trash2 className="size-4 shrink-0" aria-hidden />
                            {t("gatewayQuality.fusion.remove")}
                        </Button>
                    </div>
                ) : null}
            </CardBody>
        </Card>
    );
}
