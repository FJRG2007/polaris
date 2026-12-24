"use client";

/**
 * Custom: every rule of the security profile, set one by one.
 *
 * Each window offers the same values the server accepts (`CUSTOM_RULE_OPTIONS`),
 * and anything looser than the floor - the instance's profile and what its policy
 * requires - is offered disabled with the reason beside the rule, so the screen
 * never builds a choice the server would refuse. The rules are checked against
 * the same schema the server parses with, on every change.
 *
 * "New sign-ins" is one control for two stored rules (the passkey requirement and
 * advanced protection), and the second step reads as covered while a passkey is
 * required, since a passkey sign-in is both steps at once.
 */

import { useId, type ReactNode } from "react";
import { cn, Select, settingType, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RULE_ROWS, RuleLabel, windowValue } from "@/components/security-profile-rule";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    CUSTOM_RULE_OPTIONS,
    customSecurityRulesSchema,
    looserRuleKeys,
    NEW_SIGN_IN_LEVELS,
    newSignInLevel,
    NO_PROFILE_RULES,
    withNewSignInLevel,
    type CustomWindowKey,
    type SecurityProfileRules,
    type SecurityRuleKey
} from "@polaris/core";

export interface CustomRulesControl {
    rules: SecurityProfileRules;
    onChange: (next: SecurityProfileRules) => void;
    /** The loosest each rule may be. */
    floor: SecurityProfileRules;
    /** Why a rule cannot go looser than the floor, said once per locked rule. */
    floorReason: string;
    /** Why these rules cannot be chosen right now, or null when they can. An
     *  empty string disables without words, for a reason said once elsewhere. */
    refuse?: (next: SecurityProfileRules) => string | null;
    /** Said once under "New sign-ins", for what holds its lower levels back. */
    newSignInsNote?: ReactNode;
    /** Why nothing can be changed here, or null. */
    locked?: string | null;
}

const WINDOWS: readonly CustomWindowKey[] = [
    "trustedDeviceMs",
    "sessionMaxMinutes",
    "stepUpGrantMs",
    "reauthMs"
];

/** Whether these rules are looser than the floor for any of `keys`. */
function belowFloor(
    rules: SecurityProfileRules,
    floor: SecurityProfileRules,
    keys: readonly SecurityRuleKey[]
): boolean {
    return looserRuleKeys(rules, floor).some((key) => keys.includes(key));
}

/** Whether the floor sets this rule tighter than having no profile would. */
function setByFloor(key: SecurityRuleKey, floor: SecurityProfileRules): boolean {
    return looserRuleKeys(NO_PROFILE_RULES, floor).includes(key);
}

export function CustomRulesEditor({ control }: { control: CustomRulesControl }) {
    const t = useTranslations("components");
    const id = useId();
    const { rules, floor, refuse, locked } = control;
    const problem = !customSecurityRulesSchema.safeParse(rules).success;
    const blocked = (next: SecurityProfileRules) => refuse?.(next) != null;
    const level = newSignInLevel(rules);
    const passkeyKeys: readonly SecurityRuleKey[] = ["phishingResistant", "advancedProtection"];

    const secondFactorReason =
        locked ??
        (rules.phishingResistant
            ? t("securityProfile.passkeyCoversHint")
            : rules.secondFactor && floor.secondFactor
              ? control.floorReason
              : (refuse?.({ ...rules, secondFactor: !rules.secondFactor }) ?? null));

    return (
        <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
            <div className="min-w-0">
                <h3 id={`${id}-title`} className="text-sm font-medium">
                    {t("securityProfile.custom.title")}
                </h3>
                <p className={settingType.hint}>{t("securityProfile.custom.hint")}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1">
                    <div className={cn(settingType.body, "font-medium")}>
                        <RuleLabel rule="newSignIns" />
                    </div>
                    <Select
                        value={level}
                        disabled={Boolean(locked)}
                        aria-label={t("securityProfile.rows.newSignIns")}
                        onValueChange={(next) =>
                            control.onChange(
                                withNewSignInLevel(
                                    rules,
                                    next as (typeof NEW_SIGN_IN_LEVELS)[number]
                                )
                            )
                        }
                        options={NEW_SIGN_IN_LEVELS.map((option) => {
                            const next = withNewSignInLevel(rules, option);
                            return {
                                value: option,
                                label: t(`securityProfile.newSignIns.${option}`, {
                                    count: ADVANCED_PROTECTION_MIN_PASSKEYS
                                }),
                                disabled:
                                    option !== level &&
                                    (belowFloor(next, floor, passkeyKeys) || blocked(next))
                            };
                        })}
                    />
                    {setByFloor("phishingResistant", floor) ? (
                        <p className={settingType.hint}>{control.floorReason}</p>
                    ) : null}
                    {control.newSignInsNote}
                </div>
                <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className={cn(settingType.body, "font-medium")}>
                            <RuleLabel rule="secondFactor" />
                        </div>
                        {secondFactorReason ? (
                            <p id={`${id}-second-why`} className={settingType.hint}>
                                {secondFactorReason}
                            </p>
                        ) : null}
                    </div>
                    <Switch
                        checked={rules.secondFactor || rules.phishingResistant}
                        disabled={secondFactorReason !== null}
                        onChange={(next) => control.onChange({ ...rules, secondFactor: next })}
                        aria-label={t("securityProfile.rows.secondFactor")}
                        aria-describedby={secondFactorReason ? `${id}-second-why` : undefined}
                    />
                </div>
                {WINDOWS.map((key) => {
                    const value = rules[key];
                    return (
                        <div key={key} className="flex min-w-0 flex-col gap-1">
                            <div className={cn(settingType.body, "font-medium")}>
                                <RuleLabel rule={key} />
                            </div>
                            <Select
                                value={String(value)}
                                disabled={Boolean(locked)}
                                aria-label={t(`securityProfile.rows.${RULE_ROWS[key]}`)}
                                onValueChange={(next) =>
                                    control.onChange({ ...rules, [key]: Number(next) })
                                }
                                options={CUSTOM_RULE_OPTIONS[key].map((option) => {
                                    const next = { ...rules, [key]: option };
                                    return {
                                        value: String(option),
                                        label: windowValue(key, option, t),
                                        disabled:
                                            belowFloor(next, floor, [key]) ||
                                            (option !== value && blocked(next))
                                    };
                                })}
                            />
                            {setByFloor(key, floor) ? (
                                <p className={settingType.hint}>
                                    {t("securityProfile.custom.atMost", {
                                        value: windowValue(key, floor[key], t),
                                        reason: control.floorReason
                                    })}
                                </p>
                            ) : null}
                        </div>
                    );
                })}
            </div>
            {problem ? (
                <p role="alert" className={settingType.error}>
                    {t("securityProfile.custom.invalid")}
                </p>
            ) : null}
        </section>
    );
}
