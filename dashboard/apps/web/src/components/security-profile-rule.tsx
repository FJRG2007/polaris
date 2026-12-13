"use client";

/**
 * One security-profile rule in words: its label with the info icon that says
 * what it changes day to day, and its value. Shared by the profile cards and the
 * Custom rules, so both say a window the same way.
 */

import { cn } from "@polaris/ui";
import { InfoTip } from "@/components/info-tip";
import type { SecurityRuleKey } from "@polaris/core";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A window in the largest unit that divides it. */
export function duration(ms: number, t: NamespaceTranslator<"components">): string {
    if (ms % DAY === 0) return t("securityProfile.duration.days", { count: ms / DAY });
    if (ms % HOUR === 0) return t("securityProfile.duration.hours", { count: ms / HOUR });
    if (ms % MINUTE === 0) return t("securityProfile.duration.minutes", { count: ms / MINUTE });
    return t("securityProfile.duration.seconds", { count: Math.round(ms / SECOND) });
}

/** The row label and explanation each rule is listed under. */
export const RULE_ROWS = {
    secondFactor: "secondFactor",
    trustedDeviceMs: "trustedDevice",
    sessionMaxMinutes: "session",
    stepUpGrantMs: "stepUp",
    reauthMs: "reauth",
    phishingResistant: "phishingResistant",
    advancedProtection: "advancedProtection"
} as const satisfies Record<SecurityRuleKey, string>;

/** One rule's value in words. A remembered-device window of 0 is "Never". */
export function ruleValue(
    key: SecurityRuleKey,
    value: number | boolean,
    t: NamespaceTranslator<"components">
): string {
    if (typeof value === "boolean") {
        return value ? t("securityProfile.required") : t("securityProfile.notRequired");
    }
    if (key === "trustedDeviceMs" && value === 0) return t("securityProfile.never");
    if (key === "sessionMaxMinutes") {
        return value === 0 ? t("securityProfile.noLimit") : duration(value * MINUTE, t);
    }
    return duration(value, t);
}

/** A rule's label with the info icon that explains it. */
export function RuleLabel({ rule, className }: { rule: SecurityRuleKey; className?: string }) {
    const t = useTranslations("components");
    const row = RULE_ROWS[rule];
    const rowLabel = t(`securityProfile.rows.${row}`);
    return (
        <span className={cn("flex min-w-0 items-start gap-1", className)}>
            <span className="min-w-0">{rowLabel}</span>
            <InfoTip
                label={t("securityProfile.infoLabel", { row: rowLabel })}
                text={t(`securityProfile.hints.${row}`)}
                className="-my-0.5"
            />
        </span>
    );
}
