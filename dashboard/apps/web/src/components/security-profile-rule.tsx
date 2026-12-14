"use client";

/**
 * One security-profile rule in words: its label with the info icon that says
 * what it changes day to day, and its value. Shared by the profile cards and the
 * Custom rules, so both say a window the same way.
 *
 * The screens show six rules. The passkey requirement and advanced protection are
 * stored apart but shown as one, "New sign-ins", with three levels: what may open
 * a new sign-in at all.
 */

import { cn } from "@polaris/ui";
import { InfoTip } from "@/components/info-tip";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    newSignInLevel,
    type SecurityProfileRules
} from "@polaris/core";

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

/** The rules a screen shows, in order. */
export const DISPLAY_ROWS = [
    "newSignIns",
    "secondFactor",
    "trustedDeviceMs",
    "sessionMaxMinutes",
    "stepUpGrantMs",
    "reauthMs"
] as const;

export type DisplayRow = (typeof DISPLAY_ROWS)[number];

/** The translation row each shown rule is listed under. */
export const RULE_ROWS = {
    newSignIns: "newSignIns",
    secondFactor: "secondFactor",
    trustedDeviceMs: "trustedDevice",
    sessionMaxMinutes: "session",
    stepUpGrantMs: "stepUp",
    reauthMs: "reauth"
} as const satisfies Record<DisplayRow, string>;

/** A window's value in words. A remembered-device window of 0 is "Never". */
export function windowValue(
    row: "trustedDeviceMs" | "sessionMaxMinutes" | "stepUpGrantMs" | "reauthMs",
    value: number,
    t: NamespaceTranslator<"components">
): string {
    if (row === "trustedDeviceMs" && value === 0) return t("securityProfile.never");
    if (row === "sessionMaxMinutes") {
        return value === 0 ? t("securityProfile.noLimit") : duration(value * MINUTE, t);
    }
    return duration(value, t);
}

/**
 * One shown rule's value. A passkey sign-in is both steps at once, so where new
 * sign-ins need a passkey the second step reads as covered by it.
 */
export function rowValue(
    row: DisplayRow,
    rules: SecurityProfileRules,
    t: NamespaceTranslator<"components">,
    neverRemember = false
): string {
    switch (row) {
        case "newSignIns":
            return t(`securityProfile.newSignIns.${newSignInLevel(rules)}`, {
                count: ADVANCED_PROTECTION_MIN_PASSKEYS
            });
        case "secondFactor":
            if (rules.phishingResistant) return t("securityProfile.passkeyCovers");
            return rules.secondFactor
                ? t("securityProfile.required")
                : t("securityProfile.notRequired");
        case "trustedDeviceMs":
            return windowValue(row, neverRemember ? 0 : rules.trustedDeviceMs, t);
        default:
            return windowValue(row, rules[row], t);
    }
}

/** A rule's label with the info icon that explains it. */
export function RuleLabel({ rule, className }: { rule: DisplayRow; className?: string }) {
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
