"use client";

/**
 * Session limits and the new-device rule, for whichever layer is editing them:
 * the instance (Management > Security), an organization (its settings) or an
 * account (Account > Access rules). One card for all three, so the three can
 * never drift apart in what they offer or how they word it.
 *
 * What a layer inherits from those above it is shown on each field, and the
 * field refuses to go past it as it is typed - against the same schema and the
 * same inheritance check the server applies on save.
 */

import * as core from "@polaris/core";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, Input, Select, SettingRow, cn, settingType } from "@polaris/ui";

type Level = "instance" | "organization" | "account";
type Result = { error?: string; ok?: string; stepUp?: boolean };
type NumberField = "maxSignedIn" | "maxActive" | "activeWindowMinutes" | "newDeviceSessionMinutes";

const BOUNDS: Record<NumberField, { min: number; max: number }> = {
    maxSignedIn: core.SESSION_LIMIT_BOUNDS.sessions,
    maxActive: core.SESSION_LIMIT_BOUNDS.sessions,
    activeWindowMinutes: core.SESSION_LIMIT_BOUNDS.activeWindow,
    newDeviceSessionMinutes: core.SESSION_LIMIT_BOUNDS.newDeviceMinutes
};

/** The draft as typed: numbers stay text until they parse, so a half-typed one is not lost. */
interface Draft {
    maxSignedIn: string;
    maxActive: string;
    activeWindowMinutes: string;
    newDeviceSessionMinutes: string;
    overflow: core.SessionOverflow | null;
    newDevice: core.NewDeviceRule | null;
}

function draftOf(layer: core.SessionLimitLayer): Draft {
    const text = (value: number | null) => (value === null ? "" : String(value));
    return {
        maxSignedIn: text(layer.maxSignedIn),
        maxActive: text(layer.maxActive),
        activeWindowMinutes: text(layer.activeWindowMinutes),
        newDeviceSessionMinutes: text(layer.newDeviceSessionMinutes),
        overflow: layer.overflow,
        newDevice: layer.newDevice === "off" ? null : layer.newDevice
    };
}

/** The draft as a layer, or which fields do not parse as whole numbers. */
function layerOf(draft: Draft): { layer: Record<string, unknown>; bad: NumberField[] } {
    const bad: NumberField[] = [];
    const number = (field: NumberField) => {
        const raw = draft[field].trim();
        if (raw === "") return null;
        if (!/^\d+$/.test(raw)) {
            bad.push(field);
            return null;
        }
        return Number(raw);
    };
    return {
        layer: {
            maxSignedIn: number("maxSignedIn"),
            maxActive: number("maxActive"),
            activeWindowMinutes: number("activeWindowMinutes"),
            newDeviceSessionMinutes: number("newDeviceSessionMinutes"),
            overflow: draft.overflow,
            newDevice: draft.newDevice
        },
        bad
    };
}

export function SessionLimitsCard({
    level,
    value,
    inherited,
    onSave,
    stepUpPurpose
}: {
    level: Level;
    /** This layer as stored. */
    value: core.SessionLimitLayer;
    /** What the layers above set; null for the instance, which has none. */
    inherited: core.EffectiveSessionLimits | null;
    onSave: (layer: core.SessionLimitLayer) => Promise<Result>;
    /** The fresh proof a save that loosens this layer asks for. */
    stepUpPurpose: "lower-security" | "account-profile";
}) {
    const t = useTranslations("components");
    const tc = useTranslations("common");
    const router = useRouter();
    const gate = useStepUpGate(stepUpPurpose);
    const [draft, setDraft] = useState<Draft>(() => draftOf(value));
    const [advanced, setAdvanced] = useState(
        value.activeWindowMinutes !== null || value.newDeviceSessionMinutes !== null
    );
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<Result | null>(null);

    const source = (from: core.SessionLimitSource | null) =>
        from === "instance"
            ? t("sessionLimits.sources.instance")
            : from === "organization"
              ? t("sessionLimits.sources.organization")
              : t("sessionLimits.sources.account");

    // Validated as typed, against what the server checks on save.
    const checked = useMemo(() => {
        const { layer, bad } = layerOf(draft);
        const errors: Partial<Record<NumberField, string>> = {};
        for (const field of bad) errors[field] = t("sessionLimits.errors.range", BOUNDS[field]);
        const parsed = core.sessionLimitLayerInputSchema.safeParse(layer);
        if (!parsed.success) {
            for (const issue of parsed.error.issues) {
                const field = issue.path[0] as NumberField;
                if (field in BOUNDS)
                    errors[field] ??= t("sessionLimits.errors.range", BOUNDS[field]);
            }
            return { layer: null, errors };
        }
        if (inherited) {
            for (const field of core.looserThanInherited(parsed.data, inherited)) {
                errors[field] =
                    field === "activeWindowMinutes"
                        ? t("sessionLimits.errors.windowShorter", {
                              value: inherited.activeWindowMinutes,
                              source: source(inherited.from.activeWindowMinutes)
                          })
                        : t("sessionLimits.errors.overCap", {
                              value: inherited[field] ?? 0,
                              source: source(inherited.from[field])
                          });
            }
        }
        return { layer: Object.keys(errors).length === 0 ? parsed.data : null, errors };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft, inherited]);

    const changed =
        checked.layer !== null && JSON.stringify(checked.layer) !== JSON.stringify(value);

    async function save() {
        if (!checked.layer) return;
        setBusy(true);
        setResult(null);
        const layer = checked.layer;
        const response = await gate.run(() =>
            onSave(layer).catch((): Result => ({ error: t("sessionLimits.errors.saveFailed") }))
        );
        setBusy(false);
        setResult(response);
        if (response && !response.error) router.refresh();
    }

    function set<K extends keyof Draft>(key: K, next: Draft[K]) {
        setResult(null);
        setDraft((current) => ({ ...current, [key]: next }));
    }

    /** The inherited part of a field's hint, when a layer above set it. */
    function capHint(field: NumberField | "newDevice"): string | null {
        if (!inherited || inherited.from[field] === null) return null;
        if (field === "newDevice")
            return t("sessionLimits.inheritedRule", {
                rule: t(`sessionLimits.rules.${inherited.newDevice}`),
                source: source(inherited.from.newDevice)
            });
        if (field === "activeWindowMinutes")
            return t("sessionLimits.inheritedWindow", {
                value: inherited.activeWindowMinutes,
                source: source(inherited.from.activeWindowMinutes)
            });
        return t("sessionLimits.inheritedCap", {
            value: inherited[field] ?? 0,
            source: source(inherited.from[field])
        });
    }

    function numberRow(field: NumberField, unit: "sessions" | "minutes") {
        const hint = [t(`sessionLimits.fields.${field}.hint`), capHint(field)]
            .filter(Boolean)
            .join(" ");
        const cap = field === "activeWindowMinutes" ? null : (inherited?.[field] ?? null);
        // Nothing left to choose when the cap above is already the smallest allowed.
        const locked = cap !== null && cap <= BOUNDS[field].min;
        return (
            <SettingRow
                id={`session-limits-${field}`}
                label={t(`sessionLimits.fields.${field}.label`)}
                hint={hint}
                error={checked.errors[field]}
            >
                <div className="flex items-center gap-2">
                    <Input
                        id={`session-limits-${field}-input`}
                        inputMode="numeric"
                        className="w-24"
                        value={draft[field]}
                        disabled={locked}
                        placeholder={cap !== null ? String(cap) : t("sessionLimits.noLimit")}
                        aria-labelledby={`session-limits-${field}-label`}
                        aria-describedby={`session-limits-${field}-hint`}
                        aria-invalid={checked.errors[field] ? true : undefined}
                        onChange={(event) => set(field, event.target.value)}
                    />
                    <span className={cn(settingType.small, "text-muted-foreground")}>
                        {t(`sessionLimits.units.${unit}`)}
                    </span>
                </div>
            </SettingRow>
        );
    }

    const inheritedRank = core.newDeviceRank(inherited?.newDevice ?? "off");
    const ruleLocked = inheritedRank === core.newDeviceRank("block");

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">{t("sessionLimits.title")}</h2>
                    <p className={settingType.hint}>{t(`sessionLimits.intro.${level}`)}</p>
                </div>

                {numberRow("maxSignedIn", "sessions")}
                <SettingRow
                    id="session-limits-overflow"
                    label={t("sessionLimits.fields.overflow.label")}
                    hint={t("sessionLimits.fields.overflow.hint")}
                >
                    <Select
                        className="w-56 max-w-full"
                        aria-label={t("sessionLimits.fields.overflow.label")}
                        value={draft.overflow ?? inherited?.overflow ?? "choose"}
                        onValueChange={(next) => set("overflow", next as core.SessionOverflow)}
                        options={core.SESSION_OVERFLOWS.map((option) => ({
                            value: option,
                            label: t(`sessionLimits.overflow.${option}`)
                        }))}
                    />
                </SettingRow>
                {numberRow("maxActive", "sessions")}
                <SettingRow
                    id="session-limits-newDevice"
                    label={t("sessionLimits.fields.newDevice.label")}
                    hint={[t("sessionLimits.fields.newDevice.hint"), capHint("newDevice")]
                        .filter(Boolean)
                        .join(" ")}
                >
                    <Select
                        className="w-56 max-w-full"
                        aria-label={t("sessionLimits.fields.newDevice.label")}
                        disabled={ruleLocked}
                        value={
                            core.newDeviceRank(draft.newDevice) >= inheritedRank
                                ? (draft.newDevice ?? "off")
                                : (inherited?.newDevice ?? "off")
                        }
                        onValueChange={(next) =>
                            set("newDevice", next === "off" ? null : (next as core.NewDeviceRule))
                        }
                        options={core.NEW_DEVICE_RULES.map((rule) => ({
                            value: rule,
                            label: t(`sessionLimits.rules.${rule}`),
                            // A layer can only ask for more than the ones above.
                            disabled: core.newDeviceRank(rule) < inheritedRank
                        }))}
                    />
                </SettingRow>

                <div className="flex flex-col gap-4">
                    <button
                        type="button"
                        className={cn(
                            settingType.body,
                            "w-fit text-muted-foreground underline-offset-2 hover:underline"
                        )}
                        aria-expanded={advanced}
                        onClick={() => setAdvanced((open) => !open)}
                    >
                        {advanced
                            ? t("sessionLimits.hideAdvanced")
                            : t("sessionLimits.showAdvanced")}
                    </button>
                    {advanced ? (
                        <>
                            {numberRow("activeWindowMinutes", "minutes")}
                            {numberRow("newDeviceSessionMinutes", "minutes")}
                        </>
                    ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <Button
                        onClick={() => void save()}
                        disabled={!changed || busy}
                        aria-disabled={!changed || busy}
                    >
                        {busy ? tc("actions.saving") : tc("actions.save")}
                    </Button>
                    {result?.error ? (
                        <span role="alert" className={settingType.error}>
                            {result.error}
                        </span>
                    ) : result?.ok ? (
                        <span className={cn(settingType.small, "text-muted-foreground")}>
                            {result.ok}
                        </span>
                    ) : null}
                </div>
                {gate.dialog}
            </CardBody>
        </Card>
    );
}
