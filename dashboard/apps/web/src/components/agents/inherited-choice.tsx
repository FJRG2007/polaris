"use client";

/**
 * A setting a repository either follows or answers for itself.
 *
 * One control for every such setting on a repository's pages: the select's
 * first option says what is inherited right now ("Inherited: On"), the others
 * are this repository's own answers, and a badge beside it says at a glance
 * which of the two is in force, so nobody has to open it to know.
 */

import { Badge, Select } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** What the select stores for "do not decide this here". */
const INHERIT = "__inherit__";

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
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
                <label htmlFor={id} className="min-w-0 truncate text-sm font-medium" title={label}>
                    {label}
                </label>
                <Badge variant={value === null ? "neutral" : "primary"} className="shrink-0">
                    {value === null ? t("repoPage.inheritedBadge") : t("repoPage.setHereBadge")}
                </Badge>
            </div>
            <Select
                id={id}
                value={value ?? INHERIT}
                onValueChange={(next) => onChange(next === INHERIT ? null : (next as T))}
                options={[
                    { value: INHERIT, label: t("settingsFields.inherit", { value: inherited }) },
                    ...options
                ]}
            />
            {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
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
