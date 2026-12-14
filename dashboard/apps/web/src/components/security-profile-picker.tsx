"use client";

/**
 * The security profiles side by side, each one a choice.
 *
 * Shared by Admin > Security, where it sets the instance's profile, and Account >
 * Security, where a person raises their own. Each card is one line saying what
 * the level is for, with its rules behind "Details" so the levels can be scanned
 * at a glance. The rules are read from the same table the server enforces
 * (`SECURITY_PROFILE_RULES`), so the screen cannot promise a window the server
 * does not keep, and every rule carries an info icon saying what it changes.
 *
 * With `custom` (the account screen only) there is one more card, Custom, and
 * choosing it opens the rules to set one by one. "No profile" is offered only
 * where `offerOff` says so (the instance's screen).
 *
 * With `alwaysAsk` it also carries the switch that stops remembered devices from
 * skipping the second step at all, and the cards show that as "Never";
 * `neverRemember` shows the same without the switch.
 */

import { Check } from "lucide-react";
import { useId, type ReactNode } from "react";
import { InfoTip } from "@/components/info-tip";
import { cn, settingType, Switch } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DISPLAY_ROWS, RuleLabel, rowValue } from "@/components/security-profile-rule";
import { CustomRulesEditor, type CustomRulesControl } from "@/components/security-profile-custom";
import {
    SECURITY_PROFILE_RULES,
    SECURITY_PROFILES,
    type AccountSecurityProfileChoice,
    type SecurityProfileRules
} from "@polaris/core";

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
    neverRemember = false,
    offerOff = true,
    custom,
    note
}: {
    value: Choice;
    onChange: (next: Choice) => void;
    /** Why a choice cannot be picked right now, or null when it can. An empty
     *  string holds it back without words, for a reason said once in `note`. */
    unavailable: (choice: Choice) => string | null;
    /** The radio group's accessible name. */
    label: string;
    alwaysAsk?: AlwaysAskControl;
    /** Remembered devices never skip the second step, whatever the level says. */
    neverRemember?: boolean;
    /** Offers "No profile". */
    offerOff?: boolean;
    /** Offers Custom, and sets its rules. The account screen only. */
    custom?: CustomRulesControl;
    /** Said once under the levels, while no Custom rules are open. */
    note?: ReactNode;
}) {
    const t = useTranslations("components");
    const offReason = unavailable("off" as Choice);
    const alwaysAskId = useId();
    const never = neverRemember || alwaysAsk?.value === true;
    const cards: { choice: Choice; rules: SecurityProfileRules }[] = [
        ...SECURITY_PROFILES.map((level) => ({
            choice: level as Choice,
            rules: SECURITY_PROFILE_RULES[level]
        })),
        ...(custom ? [{ choice: "custom" as Choice, rules: custom.rules }] : [])
    ];
    const customOpen = custom !== undefined && value === "custom";

    return (
        <div className="flex flex-col gap-3">
            <div
                role="radiogroup"
                aria-label={label}
                className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
            >
                {cards.map(({ choice: level, rules }) => {
                    const reason = unavailable(level);
                    const chosen = value === level;
                    const choose = () => {
                        if (reason === null) onChange(level);
                    };
                    return (
                        // The card is the choice; the radio is its heading, so the
                        // details under it can be opened without picking it.
                        <div
                            key={level}
                            onClick={choose}
                            className={cn(
                                "flex min-w-0 flex-col gap-1.5 rounded-lg border p-3 transition-colors",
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
                                className="flex min-w-0 flex-col gap-1 rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                            <details
                                className="group min-w-0"
                                onClick={(event) => event.stopPropagation()}
                            >
                                <summary
                                    className={cn(
                                        settingType.small,
                                        "w-fit cursor-pointer text-foreground-subtle hover:text-foreground"
                                    )}
                                >
                                    {t("securityProfile.details")}
                                </summary>
                                <dl className="mt-2 flex flex-col gap-1.5 border-t border-border pt-2">
                                    {DISPLAY_ROWS.map((row) => (
                                        <div key={row} className="flex min-w-0 flex-col">
                                            <dt
                                                className={cn(
                                                    settingType.small,
                                                    "text-foreground-subtle"
                                                )}
                                            >
                                                <RuleLabel rule={row} />
                                            </dt>
                                            <dd
                                                className={cn(
                                                    settingType.small,
                                                    "font-medium text-foreground"
                                                )}
                                            >
                                                {rowValue(row, rules, t, never)}
                                            </dd>
                                        </div>
                                    ))}
                                </dl>
                            </details>
                            {reason ? (
                                <span className={cn(settingType.small, "text-warning-ink")}>
                                    {reason}
                                </span>
                            ) : null}
                        </div>
                    );
                })}
            </div>
            {!customOpen ? note : null}
            {customOpen ? <CustomRulesEditor control={custom} /> : null}
            {offerOff ? (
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
                    {offReason ? (
                        <span className={cn(settingType.small, "text-foreground-subtle")}>
                            {offReason}
                        </span>
                    ) : null}
                </label>
            ) : null}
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
