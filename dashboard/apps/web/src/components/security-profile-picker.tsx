"use client";

/**
 * The security profiles side by side, each one a choice.
 *
 * Shared by Admin > Security, where it sets the instance's profile, and Account >
 * Security, where a person raises their own. The cards are the comparison: every
 * rule a profile sets is one line in each, read from the same table the server
 * enforces (`SECURITY_PROFILE_RULES`), so the screen cannot promise a window the
 * server does not keep. Every line carries an info icon saying, in plain words,
 * what it is and what it changes day to day.
 *
 * With `custom` (the account screen only) there is one more card, Custom, and
 * choosing it opens the rules to set one by one.
 *
 * With `alwaysAsk` it also carries the switch that stops remembered devices from
 * skipping the second step at all, and the cards show that as "Never".
 */

import { useId } from "react";
import { Check } from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { cn, settingType, Switch } from "@polaris/ui";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RuleLabel, ruleValue } from "@/components/security-profile-rule";
import { CustomRulesEditor, type CustomRulesControl } from "@/components/security-profile-custom";
import {
    SECURITY_PROFILE_RULES,
    SECURITY_PROFILES,
    SECURITY_RULE_KEYS,
    type AccountSecurityProfileChoice,
    type SecurityProfileRules,
    type SecurityRuleKey
} from "@polaris/core";

/** One line per rule, in the order the cards show them. */
function ruleLines(
    rules: SecurityProfileRules,
    t: NamespaceTranslator<"components">,
    alwaysAsk: boolean
): { key: SecurityRuleKey; value: string }[] {
    return SECURITY_RULE_KEYS.map((key) => ({
        key,
        value:
            key === "trustedDeviceMs" && alwaysAsk
                ? t("securityProfile.never")
                : ruleValue(key, rules[key], t)
    }));
}

/** The "always ask for the second step" switch, as the screen holding it wires it. */
export interface AlwaysAskControl {
    value: boolean;
    onChange: (next: boolean) => void;
    /** What it means for whoever this screen sets it for. */
    hint: string;
    /** Why it cannot be changed here, or null when it can. */
    locked: string | null;
}

export function SecurityProfilePicker<Choice extends AccountSecurityProfileChoice>({
    value,
    onChange,
    unavailable,
    label,
    alwaysAsk,
    custom
}: {
    value: Choice;
    onChange: (next: Choice) => void;
    /** Why a choice cannot be picked right now, or null when it can. */
    unavailable: (choice: Choice) => string | null;
    /** The radio group's accessible name. */
    label: string;
    alwaysAsk?: AlwaysAskControl;
    /** Offers Custom, and sets its rules. The account screen only. */
    custom?: CustomRulesControl;
}) {
    const t = useTranslations("components");
    const offReason = unavailable("off" as Choice);
    const alwaysAskId = useId();
    const cards: { choice: Choice; rules: SecurityProfileRules }[] = [
        ...SECURITY_PROFILES.map((level) => ({
            choice: level as Choice,
            rules: SECURITY_PROFILE_RULES[level]
        })),
        ...(custom ? [{ choice: "custom" as Choice, rules: custom.rules }] : [])
    ];

    return (
        <div className="flex flex-col gap-3">
            <div
                role="radiogroup"
                aria-label={label}
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
                {cards.map(({ choice: level, rules }) => {
                    const reason = unavailable(level);
                    const chosen = value === level;
                    const choose = () => {
                        if (reason === null) onChange(level);
                    };
                    return (
                        // The card is the choice; the radio is its heading, so the
                        // explanations under it can be buttons of their own.
                        <div
                            key={level}
                            onClick={choose}
                            className={cn(
                                "flex min-w-0 flex-col gap-2 rounded-lg border p-3 transition-colors",
                                chosen
                                    ? "border-primary bg-primary/5"
                                    : "border-border hover:bg-muted/50",
                                reason !== null
                                    ? "cursor-not-allowed opacity-60 hover:bg-transparent"
                                    : "cursor-pointer"
                            )}
                        >
                            <button
                                type="button"
                                role="radio"
                                aria-checked={chosen}
                                aria-disabled={reason !== null}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    choose();
                                }}
                                className="flex min-w-0 flex-col gap-2 rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="flex w-full items-center justify-between gap-2">
                                    <span className="truncate text-sm font-medium">
                                        {t(`securityProfile.levels.${level}`)}
                                    </span>
                                    {chosen ? (
                                        <Check
                                            className="size-4 shrink-0 text-primary"
                                            aria-hidden
                                        />
                                    ) : null}
                                </span>
                                <span className={settingType.hint}>
                                    {t(
                                        `securityProfile.summaries.${level as Exclude<Choice, "off">}`
                                    )}
                                </span>
                            </button>
                            <dl className="flex flex-col gap-1.5 border-t border-border pt-2">
                                {ruleLines(rules, t, alwaysAsk?.value === true).map((line) => (
                                    <div key={line.key} className="flex min-w-0 flex-col">
                                        <dt
                                            className={cn(
                                                settingType.small,
                                                "text-foreground-subtle"
                                            )}
                                        >
                                            <RuleLabel rule={line.key} />
                                        </dt>
                                        <dd
                                            className={cn(
                                                settingType.small,
                                                "font-medium text-foreground"
                                            )}
                                        >
                                            {line.value}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                            {reason !== null ? (
                                <span className={cn(settingType.small, "text-warning-ink")}>
                                    {reason}
                                </span>
                            ) : null}
                        </div>
                    );
                })}
            </div>
            {custom && value === "custom" ? <CustomRulesEditor control={custom} /> : null}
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
                    onChange={() => onChange("off" as Choice)}
                />
                <span className={settingType.body}>{t("securityProfile.levels.off")}</span>
                {offReason !== null ? (
                    <span className={cn(settingType.small, "text-foreground-subtle")}>
                        {offReason}
                    </span>
                ) : null}
            </label>
            {alwaysAsk ? (
                <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-3">
                    <div className="min-w-0">
                        <p className={cn(settingType.body, "flex items-start gap-1 font-medium")}>
                            <span className="min-w-0">{t("securityProfile.alwaysAsk")}</span>
                            <InfoTip
                                label={t("securityProfile.infoLabel", {
                                    row: t("securityProfile.alwaysAsk")
                                })}
                                text={t("securityProfile.hints.alwaysAsk")}
                            />
                        </p>
                        <p id={`${alwaysAskId}-hint`} className={settingType.hint}>
                            {alwaysAsk.locked ?? alwaysAsk.hint}
                        </p>
                    </div>
                    <Switch
                        checked={alwaysAsk.value}
                        disabled={alwaysAsk.locked !== null}
                        onChange={alwaysAsk.onChange}
                        aria-label={t("securityProfile.alwaysAsk")}
                        aria-describedby={`${alwaysAskId}-hint`}
                    />
                </div>
            ) : null}
        </div>
    );
}
