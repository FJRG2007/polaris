"use client";

/**
 * A setting a repository either follows or answers for itself.
 *
 * One control for every such setting on a repository's pages: the select's
 * first option says what is inherited right now ("Inherited: On"), the others
 * are this repository's own answers, and a badge marks the ones set here, so
 * nobody has to open it to know.
 */

import type { ReactNode } from "react";
import { Badge, Input, Select, Textarea } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** What the select stores for "do not decide this here". */
const INHERIT = "__inherit__";

/**
 * The frame of every such setting: its label, the badge that says whether it is
 * inherited or set here, the control, and the hint. The select, count, text and
 * list variants differ only in the control they put inside.
 */
export function InheritedField({
    id,
    label,
    hint,
    inheriting,
    saysSo = false,
    children
}: {
    id?: string;
    label: string;
    hint?: string;
    /** True while nothing is set here and the tiers above decide. */
    inheriting: boolean;
    /** The control itself reads "Inherited: ...", so no badge repeats it. */
    saysSo?: boolean;
    children: ReactNode;
}) {
    const t = useTranslations("agents");
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
                <label
                    htmlFor={id}
                    className="min-w-0 truncate text-[0.8125rem] font-medium"
                    title={label}
                >
                    {label}
                </label>
                {inheriting && saysSo ? null : (
                    <Badge variant={inheriting ? "neutral" : "primary"} className="shrink-0">
                        {inheriting ? t("repoPage.inheritedBadge") : t("repoPage.setHereBadge")}
                    </Badge>
                )}
            </div>
            {children}
            {hint ? <p className="text-[0.6875rem] text-muted-foreground">{hint}</p> : null}
        </div>
    );
}

export function InheritedChoice<T extends string>({
    id,
    label,
    hint,
    value,
    inherited,
    options,
    onChange
}: {
    id?: string;
    label: string;
    hint?: string;
    /** This repository's own answer; null follows the tiers above. */
    value: T | null;
    /** What following them means now, in words ("On", "Restricted"). */
    inherited: string;
    options: ReadonlyArray<{ value: T; label: string }>;
    onChange: (next: T | null) => void;
}) {
    const t = useTranslations("agents");
    return (
        <InheritedField id={id} label={label} hint={hint} inheriting={value === null} saysSo>
            <Select
                id={id}
                value={value ?? INHERIT}
                onValueChange={(next) => onChange(next === INHERIT ? null : (next as T))}
                options={[
                    { value: INHERIT, label: t("settingsFields.inherit", { value: inherited }) },
                    ...options
                ]}
            />
        </InheritedField>
    );
}

/** A whole number, or follow the tiers above. Kept as typed so clearing the
 *  field to type another number does not snap it back. */
export function InheritedCount({
    id,
    label,
    hint,
    value,
    inherited,
    max,
    onChange
}: {
    id?: string;
    label: string;
    hint?: string;
    value: number | null;
    inherited: number;
    max: number;
    onChange: (next: number | null) => void;
}) {
    const t = useTranslations("agents");
    return (
        <InheritedField id={id} label={label} hint={hint} inheriting={value === null} saysSo>
            <Input
                id={id}
                type="number"
                inputMode="numeric"
                min={0}
                max={max}
                value={value === null ? "" : String(value)}
                placeholder={t("settingsFields.inherit", { value: String(inherited) })}
                onChange={(event) => {
                    const raw = event.target.value.trim();
                    if (raw === "") return onChange(null);
                    const number = Math.trunc(Number(raw));
                    if (Number.isFinite(number)) onChange(Math.min(max, Math.max(0, number)));
                }}
            />
        </InheritedField>
    );
}

/** Free text, or follow the tiers above while it is empty. */
export function InheritedText({
    id,
    label,
    hint,
    value,
    inherited,
    placeholder,
    maxLength,
    onChange
}: {
    id?: string;
    label: string;
    hint?: string;
    value: string | null;
    inherited: string;
    placeholder: string;
    maxLength: number;
    onChange: (next: string | null) => void;
}) {
    return (
        <InheritedField id={id} label={label} hint={hint} inheriting={value === null}>
            <Textarea
                id={id}
                rows={2}
                maxLength={maxLength}
                value={value ?? ""}
                placeholder={inherited || placeholder}
                onChange={(event) =>
                    onChange(event.target.value === "" ? null : event.target.value)
                }
            />
        </InheritedField>
    );
}

/** Yes, no, or follow the tiers above. */
export function InheritedSwitch({
    id,
    label,
    hint,
    value,
    inherited,
    onChange
}: {
    id?: string;
    label: string;
    hint?: string;
    value: boolean | null;
    inherited: boolean;
    onChange: (next: boolean | null) => void;
}) {
    const t = useTranslations("agents");
    return (
        <InheritedChoice
            id={id}
            label={label}
            hint={hint}
            value={value === null ? null : (String(value) as "true" | "false")}
            inherited={inherited ? t("settingsFields.on") : t("settingsFields.off")}
            options={[
                { value: "true", label: t("settingsFields.on") },
                { value: "false", label: t("settingsFields.off") }
            ]}
            onChange={(next) => onChange(next === null ? null : next === "true")}
        />
    );
}
