"use client";

/**
 * A length of time: a few usual choices, "No limit" where it makes sense, and an
 * exact length in days, hours and minutes beside them. One field for the portal's
 * time online, a code's time and a code's validity.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { digits, joinMinutes, splitMinutes, type Parts } from "@/lib/router/portal/duration";

type Unit = keyof Parts;

const NONE = "none";
const CUSTOM = "custom";

/** `90` as "1 h 30 min": the same units in every list. */
export function durationText(minutes: number, t: ReturnType<typeof useTranslations>): string {
    const { d, h, m } = splitMinutes(minutes);
    return [
        d ? t("portal.units.d", { n: d }) : "",
        h ? t("portal.units.h", { n: h }) : "",
        m || (!d && !h) ? t("portal.units.m", { n: m }) : ""
    ]
        .filter(Boolean)
        .join(" ");
}

export function DurationField({
    id,
    label,
    hint,
    error,
    value,
    onChange,
    presets,
    allowNone,
    units = ["d", "h", "m"]
}: {
    id: string;
    label: string;
    hint?: string;
    error?: string | null;
    /** Minutes; null is no limit. */
    value: number | null;
    onChange: (next: number | null) => void;
    presets: readonly number[];
    allowNone: boolean;
    /** The boxes of the exact length. */
    units?: readonly Unit[];
}) {
    const t = useTranslations("router");
    const [custom, setCustom] = useState(value !== null && !presets.includes(value));
    const [typed, setTyped] = useState<Record<Unit, string>>(() => {
        const parts = splitMinutes(value ?? 0);
        return { d: String(parts.d || ""), h: String(parts.h || ""), m: String(parts.m || "") };
    });
    const selected =
        value === null ? NONE : custom || !presets.includes(value) ? CUSTOM : String(value);

    function type(unit: Unit, text: string) {
        const next = { ...typed, [unit]: text.replace(/\D/g, "") };
        setTyped(next);
        onChange(
            joinMinutes({
                d: units.includes("d") ? digits(next.d) : 0,
                h: units.includes("h") ? digits(next.h) : 0,
                m: units.includes("m") ? digits(next.m) : 0
            })
        );
    }

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Field id={id} label={label} hint={hint} error={selected === CUSTOM ? null : (error ?? null)}>
                <ui.Select
                    id={id}
                    aria-label={label}
                    value={selected}
                    onValueChange={(next) => {
                        if (next === CUSTOM) {
                            setCustom(true);
                            onChange(
                                joinMinutes({
                                    d: units.includes("d") ? digits(typed.d) : 0,
                                    h: units.includes("h") ? digits(typed.h) : 0,
                                    m: units.includes("m") ? digits(typed.m) : 0
                                })
                            );
                            return;
                        }
                        // The parent may refuse no limit (it asks first), so the boxes stay as they were.
                        if (next === NONE) return onChange(null);
                        setCustom(false);
                        onChange(Number(next));
                    }}
                    options={[
                        ...presets.map((minutes) => ({
                            value: String(minutes),
                            label: durationText(minutes, t)
                        })),
                        ...(allowNone ? [{ value: NONE, label: t("portal.noLimit") }] : []),
                        { value: CUSTOM, label: t("portal.custom.option") }
                    ]}
                />
            </Field>
            {selected === CUSTOM ? (
                <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label={label}>
                    {units.map((unit) => (
                        <div key={unit} className="flex min-w-0 flex-1 flex-col gap-1">
                            <label className="text-xs text-muted-foreground" htmlFor={`${id}-${unit}`}>
                                {t(`portal.custom.${unit}`)}
                            </label>
                            <ui.Input
                                id={`${id}-${unit}`}
                                inputMode="numeric"
                                value={typed[unit]}
                                placeholder="0"
                                onChange={(event) => type(unit, event.target.value)}
                            />
                        </div>
                    ))}
                    {error ? (
                        <p role="alert" className="w-full text-xs text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
