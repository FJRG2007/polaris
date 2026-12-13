"use client";

/**
 * Custom: every rule of the security profile, set one by one.
 *
 * Each window offers the same values the server accepts (`CUSTOM_RULE_OPTIONS`),
 * and anything looser than the floor - the instance's profile and what its policy
 * requires - is offered disabled with the reason beside the rule, so the screen
 * never builds a choice the server would refuse. The rules are checked against
 * the same schema the server parses with, on every change.
 */

import { useId } from "react";
import { cn, Select, settingType, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RULE_ROWS, RuleLabel, ruleValue } from "@/components/security-profile-rule";
import {
    CUSTOM_RULE_OPTIONS,
    customSecurityRulesSchema,
    looserRuleKeys,
    NO_PROFILE_RULES,
    SECURITY_RULE_KEYS,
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
    /** Why a rule cannot take this value right now (a key to add first, a
     *  passkey sign-in to leave advanced protection), or null when it can. */
    refuse?: (rule: SecurityRuleKey, next: number | boolean) => string | null;
    /** Why nothing can be changed here, or null. */
    locked?: string | null;
}

/** Whether `value` for one rule is looser than the floor's. */
function belowFloor(
    rule: SecurityRuleKey,
    value: number | boolean,
    floor: SecurityProfileRules
): boolean {
    return looserRuleKeys({ ...floor, [rule]: value }, floor).includes(rule);
}

/** Whether the floor sets this rule tighter than having no profile would. */
function setByFloor(rule: SecurityRuleKey, floor: SecurityProfileRules): boolean {
    return looserRuleKeys(NO_PROFILE_RULES, floor).includes(rule);
}

export function CustomRulesEditor({ control }: { control: CustomRulesControl }) {
    const t = useTranslations("components");
    const id = useId();
    const { rules, floor, refuse, locked } = control;
    const checked = customSecurityRulesSchema.safeParse(rules);
    const problem = checked.success
        ? null
        : (checked.error.issues[0]?.path[0] as string | undefined);

    function set(rule: SecurityRuleKey, value: number | boolean) {
        const next = { ...rules, [rule]: value };
        // Advanced protection signs in with a passkey, so it brings the passkey
        // requirement with it rather than leaving a combination the server refuses.
        if (rule === "advancedProtection" && value === true) next.phishingResistant = true;
        control.onChange(next);
    }

    return (
        <section
            aria-labelledby={`${id}-title`}
            className="flex flex-col gap-3 rounded-lg border border-border p-3"
        >
            <div className="min-w-0">
                <h3 id={`${id}-title`} className="text-sm font-medium">
                    {t("securityProfile.custom.title")}
                </h3>
                <p className={settingType.hint}>{t("securityProfile.custom.hint")}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                {SECURITY_RULE_KEYS.map((rule) => {
                    const value = rules[rule];
                    const byFloor = setByFloor(rule, floor);
                    const fieldId = `${id}-${rule}`;
                    if (typeof value === "boolean") {
                        const forcedOn =
                            rule === "phishingResistant" && rules.advancedProtection && value;
                        const reason =
                            locked ??
                            (byFloor && value && floor[rule] === true
                                ? control.floorReason
                                : forcedOn
                                  ? t("securityProfile.custom.advancedNeedsKey")
                                  : (refuse?.(rule, !value) ?? null));
                        return (
                            <div
                                key={rule}
                                className="flex min-w-0 items-start justify-between gap-3"
                            >
                                <div className="min-w-0">
                                    <div className={cn(settingType.body, "font-medium")}>
                                        <RuleLabel rule={rule} />
                                    </div>
                                    {reason ? (
                                        <p id={`${fieldId}-why`} className={settingType.hint}>
                                            {reason}
                                        </p>
                                    ) : null}
                                </div>
                                <Switch
                                    checked={value}
                                    disabled={reason !== null}
                                    onChange={(next) => set(rule, next)}
                                    aria-label={t(`securityProfile.rows.${RULE_ROWS[rule]}`)}
                                    aria-describedby={reason ? `${fieldId}-why` : undefined}
                                />
                            </div>
                        );
                    }
                    const options = CUSTOM_RULE_OPTIONS[rule as CustomWindowKey];
                    return (
                        <div key={rule} className="flex min-w-0 flex-col gap-1">
                            <div className={cn(settingType.body, "font-medium")}>
                                <RuleLabel rule={rule} />
                            </div>
                            <Select
                                value={String(value)}
                                disabled={Boolean(locked)}
                                aria-label={t(`securityProfile.rows.${RULE_ROWS[rule]}`)}
                                onValueChange={(next) => set(rule, Number(next))}
                                options={options.map((option) => ({
                                    value: String(option),
                                    label: ruleValue(rule, option, t),
                                    disabled:
                                        belowFloor(rule, option, floor) ||
                                        (option !== value && refuse?.(rule, option) != null)
                                }))}
                            />
                            {byFloor ? (
                                <p className={settingType.hint}>
                                    {t("securityProfile.custom.atMost", {
                                        value: ruleValue(rule, floor[rule], t),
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
