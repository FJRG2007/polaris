"use client";

/**
 * The three security profiles side by side, each one a choice.
 *
 * Shared by Admin > Security, where it sets the instance's profile, and Account >
 * Security, where a person raises their own. The cards are the comparison: every
 * rule a profile sets is one line in each, read from the same table the server
 * enforces (`SECURITY_PROFILE_RULES`), so the screen cannot promise a window the
 * server does not keep.
 */

import { Check } from "lucide-react";
import { cn, settingType } from "@polaris/ui";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    SECURITY_PROFILE_RULES,
    SECURITY_PROFILES,
    type SecurityProfileChoice,
    type SecurityProfileLevel
} from "@polaris/core";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A window in the largest unit that divides it. */
function duration(ms: number, t: NamespaceTranslator<"components">): string {
    if (ms % DAY === 0) return t("securityProfile.duration.days", { count: ms / DAY });
    if (ms % HOUR === 0) return t("securityProfile.duration.hours", { count: ms / HOUR });
    if (ms % MINUTE === 0) return t("securityProfile.duration.minutes", { count: ms / MINUTE });
    return t("securityProfile.duration.seconds", { count: Math.round(ms / SECOND) });
}

/** One line per rule, in the order the cards show them. */
function ruleLines(
    level: SecurityProfileLevel,
    t: NamespaceTranslator<"components">
): { label: string; value: string }[] {
    const rules = SECURITY_PROFILE_RULES[level];
    return [
        { label: t("securityProfile.rows.secondFactor"), value: t("securityProfile.required") },
        { label: t("securityProfile.rows.trustedDevice"), value: duration(rules.trustedDeviceMs, t) },
        {
            label: t("securityProfile.rows.session"),
            value:
                rules.sessionMaxMinutes === 0
                    ? t("securityProfile.noLimit")
                    : duration(rules.sessionMaxMinutes * MINUTE, t)
        },
        { label: t("securityProfile.rows.stepUp"), value: duration(rules.stepUpGrantMs, t) },
        { label: t("securityProfile.rows.reauth"), value: duration(rules.reauthMs, t) },
        {
            label: t("securityProfile.rows.phishingResistant"),
            value: rules.phishingResistant
                ? t("securityProfile.required")
                : t("securityProfile.notRequired")
        }
    ];
}

export function SecurityProfilePicker({
    value,
    onChange,
    unavailable,
    label
}: {
    value: SecurityProfileChoice;
    onChange: (next: SecurityProfileChoice) => void;
    /** Why a choice cannot be picked right now, or null when it can. */
    unavailable: (choice: SecurityProfileChoice) => string | null;
    /** The radio group's accessible name. */
    label: string;
}) {
    const t = useTranslations("components");
    const offReason = unavailable("off");

    return (
        <div className="flex flex-col gap-3">
            <div role="radiogroup" aria-label={label} className="grid gap-3 sm:grid-cols-3">
                {SECURITY_PROFILES.map((level) => {
                    const reason = unavailable(level);
                    const chosen = value === level;
                    return (
                        <button
                            key={level}
                            type="button"
                            role="radio"
                            aria-checked={chosen}
                            aria-disabled={reason !== null}
                            onClick={() => {
                                if (reason === null) onChange(level);
                            }}
                            className={cn(
                                "flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-start transition-colors",
                                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                chosen
                                    ? "border-primary bg-primary/5"
                                    : "border-border hover:bg-muted/50",
                                reason !== null && "cursor-not-allowed opacity-60 hover:bg-transparent"
                            )}
                        >
                            <span className="flex items-center justify-between gap-2">
                                <span className="truncate text-sm font-medium">
                                    {t(`securityProfile.levels.${level}`)}
                                </span>
                                {chosen ? (
                                    <Check className="size-4 shrink-0 text-primary" aria-hidden />
                                ) : null}
                            </span>
                            <span className={settingType.hint}>
                                {t(`securityProfile.summaries.${level}`)}
                            </span>
                            <dl className="flex flex-col gap-1.5 border-t border-border pt-2">
                                {ruleLines(level, t).map((line) => (
                                    <div key={line.label} className="flex min-w-0 flex-col">
                                        <dt className={cn(settingType.small, "text-foreground-subtle")}>
                                            {line.label}
                                        </dt>
                                        <dd className={cn(settingType.small, "font-medium text-foreground")}>
                                            {line.value}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                            {reason !== null ? (
                                <span className={cn(settingType.small, "text-warning-ink")}>{reason}</span>
                            ) : null}
                        </button>
                    );
                })}
            </div>
            <label
                className={cn(
                    "flex w-fit items-center gap-2",
                    offReason !== null ? "cursor-not-allowed opacity-60" : "cursor-pointer"
                )}
            >
                <input
                    type="radio"
                    className="size-3.5 accent-primary"
                    checked={value === "off"}
                    disabled={offReason !== null}
                    onChange={() => onChange("off")}
                />
                <span className={settingType.body}>{t("securityProfile.levels.off")}</span>
                {offReason !== null ? (
                    <span className={cn(settingType.small, "text-foreground-subtle")}>{offReason}</span>
                ) : null}
            </label>
        </div>
    );
}
