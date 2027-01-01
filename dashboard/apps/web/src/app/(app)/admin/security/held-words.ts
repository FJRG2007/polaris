/**
 * How a change waiting for a second administrator reads: each value it moves,
 * in the words the screen that sets it already uses.
 */

import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { HeldDetail, HeldKind } from "@/lib/second-person/kinds";
import { AUTO_UPDATE_MODES, SECURITY_PROFILE_CHOICES } from "@polaris/core";

interface Words {
    t: NamespaceTranslator<"admin">;
    tc: NamespaceTranslator<"components">;
}

const isOneOf = <T extends string>(all: readonly T[], value: unknown): value is T =>
    (all as readonly unknown[]).includes(value);

const SEVERITIES = ["critical", "high", "medium", "low"] as const;
const LIMIT_FIELDS = [
    "maxSignedIn",
    "maxActive",
    "activeWindowMinutes",
    "overflow",
    "newDevice",
    "newDeviceSessionMinutes"
] as const;

/** What a field is called; one nobody worded shows its own name, never nothing. */
export function fieldLabel(field: string, kind: HeldKind, { t, tc }: Words): string {
    switch (field) {
        case "requireSecondFactor":
            return t("security.require.title");
        case "acceptedFactors":
            return t("security.factors.title");
        case "challengeConnectionSignIn":
            return t("security.connection.title");
        case "requireLoginApproval":
            return t("security.approval.title");
        case "requirePhishingResistant":
            return t("security.phishing.title");
        case "requirePhone":
            return t("security.phone.title");
        case "level":
            return t("security.profile.title");
        case "alwaysAsk":
            return tc("securityProfile.alwaysAsk");
        case "mode":
            return t("settings.schedule.label");
        case "at":
            return t("settings.schedule.timeLabel");
        case "times":
            return t("settings.schedule.timeLabel");
        case "enabled":
            return t("secondPerson.title");
        case "hours":
            return t("secondPerson.hours.label");
    }
    if (kind === "security.fixes" && isOneOf(SEVERITIES, field))
        return `${t("settings.security.title")}: ${t(`settings.security.severity.${field}`)}`;
    if (isOneOf(LIMIT_FIELDS, field)) return tc(`sessionLimits.fields.${field}.label`);
    return field;
}

const TIMINGS = ["immediate", "quiet", "daily", "off"] as const;
const FACTORS = ["totp", "email"] as const;
const SCOPES = ["off", "admins", "everyone"] as const;
const OVERFLOWS = ["choose", "end-oldest"] as const;
const RULES = ["off", "notify", "second-step", "passkey", "block"] as const;

export function fieldValue(
    { field }: Pick<HeldDetail, "field">,
    value: unknown,
    { t, tc }: Words
): string {
    if (typeof value === "boolean") return t(value ? "secondPerson.on" : "secondPerson.off");
    if (value === null) return LIMIT_FIELDS.some((one) => one === field) ? tc("sessionLimits.noLimit") : "-";
    if (field === "acceptedFactors" && Array.isArray(value))
        return value
            .map((one) => (isOneOf(FACTORS, one) ? t(`security.factors.${one}.label`) : String(one)))
            .join(", ");
    if (field === "requirePhishingResistant" && isOneOf(SCOPES, value))
        return t(`security.phishing.${value}`);
    if (field === "level" && isOneOf(SECURITY_PROFILE_CHOICES, value))
        return tc(`securityProfile.levels.${value}`);
    if (field === "overflow" && isOneOf(OVERFLOWS, value)) return tc(`sessionLimits.overflow.${value}`);
    if (field === "newDevice" && isOneOf(RULES, value)) return tc(`sessionLimits.rules.${value}`);
    if (field === "hours" && typeof value === "number")
        return t("secondPerson.hours.value", { days: value / 24 });
    if (field === "mode" && isOneOf(AUTO_UPDATE_MODES, value)) return t(`secondPerson.when.${value}`);
    if (isOneOf(SEVERITIES, field) && isOneOf(TIMINGS, value)) return t(`secondPerson.when.${value}`);
    if (field === "times" && typeof value === "object")
        return (
            Object.entries(value as Record<string, unknown>)
                .map(([severity, at]) =>
                    isOneOf(SEVERITIES, severity)
                        ? `${t(`settings.security.severity.${severity}`)} ${String(at)}`
                        : String(at)
                )
                .join(", ") || "-"
        );
    return typeof value === "object" ? JSON.stringify(value) : String(value);
}
