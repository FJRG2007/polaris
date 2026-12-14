"use client";

/**
 * Account > Security, the security profile: what this account is held to, by
 * whom, what that asks of the person at their next sign-in, and the button that
 * gets them ready for it. They can raise it above the instance's, never drop
 * below it, or set each rule themselves (Custom) within the same floor.
 *
 * Advanced protection lives here too: Lockdown turns it on, and Custom has it as
 * a rule. The profile says how often and how the person is asked again; advanced
 * protection says what may open a new sign-in at all.
 */

import Link from "next/link";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Feedback, type SettingLock } from "./setting-card";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { setOwnSecurityProfileAction } from "./profile-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { SecurityProfilePicker } from "@/components/security-profile-picker";
import {
    customSecurityRulesSchema,
    looserRuleKeys,
    SECURITY_PROFILE_RULES,
    securityProfileRank,
    type AccountSecurityProfileChoice,
    type SecurityProfileChoice,
    type SecurityProfileRules
} from "@polaris/core";

const PASSKEYS_PATH = "/account/security/passkeys";
const TWO_FACTOR_PATH = "/account/security/two-factor";

export interface SecurityProfileState {
    /** The level the account reads as: a preset, or "custom" (see `accountProfileView`). */
    effective: AccountSecurityProfileChoice;
    /** The rules in force, advanced protection included: what Custom starts from. */
    effectiveRules: SecurityProfileRules;
    /** The instance's level, the floor the account cannot go under. */
    instance: SecurityProfileChoice;
    /** The loosest each rule may be: the instance's profile and its policy. */
    floor: SecurityProfileRules;
    /** Whether the instance's profile is the one in force (rather than the account's own). */
    fromInstance: boolean;
    /** This session was opened before the profile was in force. */
    sessionPredates: boolean;
    hasTwoFactor: boolean;
    hasPasskey: boolean;
    /** How many passkeys can sign in, and how many advanced protection keeps. */
    passkeys: number;
    minPasskeys: number;
    /** This session was opened with a passkey, which leaving advanced protection needs. */
    passkeySession: boolean;
    /** The instance asks for the second step on every sign-in: the account cannot turn it off. */
    instanceAlwaysAsk: boolean;
    /** The account asks for it on every sign-in of its own. */
    ownAlwaysAsk: boolean;
    /** Nothing holds the account to a profile: it reads as Custom with the defaults. */
    noProfile: boolean;
}

/** The rules a choice would hold the account to. */
function rulesFor(
    choice: AccountSecurityProfileChoice,
    custom: SecurityProfileRules,
    floor: SecurityProfileRules
): SecurityProfileRules {
    if (choice === "custom") return custom;
    return choice === "off" ? floor : SECURITY_PROFILE_RULES[choice];
}

const sameRules = (a: SecurityProfileRules, b: SecurityProfileRules) =>
    looserRuleKeys(a, b).length === 0 && looserRuleKeys(b, a).length === 0;

export function SecurityProfileCard({
    state,
    lock
}: {
    state: SecurityProfileState;
    lock?: SettingLock;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const tp = useTranslations("components");
    const router = useRouter();
    const [choice, setChoice] = useState<AccountSecurityProfileChoice>(state.effective);
    const [custom, setCustom] = useState<SecurityProfileRules>(state.effectiveRules);
    const customValid = customSecurityRulesSchema.safeParse(custom).success;
    const changed =
        choice !== state.effective ||
        (choice === "custom" && !sameRules(custom, state.effectiveRules));
    const lowering = useStepUpGate("account-profile");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ error?: string; ok?: string } | null>(null);

    const active = state.effective === "off" || state.noProfile ? null : state.effective;
    const floor = securityProfileRank(state.instance);
    const advancedNow = state.effectiveRules.advancedProtection;
    // Leaving advanced protection waits for a passkey sign-in. Said once, next to
    // what would turn it off, while that is the case - not under every level.
    const leaveHeld = advancedNow && !state.passkeySession;
    const leaveNote = leaveHeld ? (
        <p className={cn(settingType.small, "text-warning-ink")}>
            {t("profile.leaveAdvancedNeedsPasskey")}
        </p>
    ) : null;
    const floorReason =
        state.instance === "off"
            ? t("profile.policyFloor")
            : t("profile.instanceFloor", {
                  level: tp(`securityProfile.levels.${state.instance}`)
              });

    /** Why the account cannot move to these rules right now, or null. */
    function refusal(rules: SecurityProfileRules): string | null {
        if (leaveHeld && !rules.advancedProtection) return "";
        if (looserRuleKeys(state.effectiveRules, rules).length === 0) return null;
        if (rules.secondFactor && !state.hasTwoFactor) return t("profile.needsSecondFactor");
        if ((rules.phishingResistant || rules.advancedProtection) && !state.hasPasskey) {
            return t("profile.needsKey");
        }
        if (rules.advancedProtection && !advancedNow && state.passkeys < state.minPasskeys) {
            return t("profile.needsKeys", { count: state.minPasskeys });
        }
        return null;
    }

    function unavailable(option: AccountSecurityProfileChoice): string | null {
        if (lock) return lock.reason;
        if (option === "custom") return null;
        if (option !== "off" && securityProfileRank(option) < floor) return floorReason;
        if (option === "off" && floor > 0) return floorReason;
        return refusal(rulesFor(option, custom, state.floor));
    }

    async function save() {
        setBusy(true);
        setResult(null);
        const response: { error?: string; ok?: string } | null = await lowering.run(() =>
            setOwnSecurityProfileAction({
                level: choice,
                ...(choice === "custom" ? { rules: custom } : {}),
                // "Always ask" has no switch here any more: its effect is the
                // remembered-device rule, so a save carries it in the rules.
                ...(state.ownAlwaysAsk && !state.instanceAlwaysAsk ? { alwaysAsk: false } : {})
            }).catch((): { error?: string; ok?: string } => ({ error: t("errors.unreadable") }))
        );
        setBusy(false);
        setResult(response);
        if (response && !response.error) router.refresh();
    }

    return (
        <Card id="security-profile" className="scroll-mt-20">
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 items-start gap-2">
                    <ShieldCheck
                        className="mt-0.5 size-4 shrink-0 text-foreground-subtle"
                        aria-hidden
                    />
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("profile.title")}</h2>
                        <p className={settingType.hint}>{t("profile.description")}</p>
                        <p className={settingType.hint}>
                            {active
                                ? t(
                                      state.fromInstance
                                          ? "profile.heldByInstance"
                                          : "profile.heldByYou",
                                      {
                                          level: tp(`securityProfile.levels.${active}`)
                                      }
                                  )
                                : t("profile.none")}
                        </p>
                    </div>
                </div>

                {active && state.sessionPredates ? (
                    <p className={settingType.hint}>{t("profile.nextSignIn")}</p>
                ) : null}
                {active && state.effectiveRules.secondFactor && !state.hasTwoFactor ? (
                    <Notice
                        text={t("profile.owesSecondFactor")}
                        action={t("profile.setUpSecondFactor")}
                        href={TWO_FACTOR_PATH}
                    />
                ) : null}
                {active && state.effectiveRules.phishingResistant && !state.hasPasskey ? (
                    <Notice
                        text={t("profile.owesKey")}
                        action={t("profile.addKey")}
                        href={PASSKEYS_PATH}
                    />
                ) : null}

                <SecurityProfilePicker
                    value={choice}
                    label={t("profile.title")}
                    onChange={(next) => {
                        setResult(null);
                        setChoice(next);
                    }}
                    unavailable={unavailable}
                    custom={{
                        rules: custom,
                        onChange: (next) => {
                            setResult(null);
                            setCustom(next);
                        },
                        floor: state.floor,
                        floorReason,
                        refuse: refusal,
                        newSignInsNote: leaveNote,
                        locked: lock ? lock.reason : null
                    }}
                    offerOff={false}
                    neverRemember={state.instanceAlwaysAsk}
                    note={leaveNote}
                />
                <div className="flex flex-wrap items-center gap-3">
                    <Button
                        onClick={() => void save()}
                        disabled={
                            !changed ||
                            busy ||
                            lock !== undefined ||
                            (choice === "custom" &&
                                (!customValid ||
                                    looserRuleKeys(custom, state.floor).length > 0 ||
                                    refusal(custom) !== null))
                        }
                    >
                        {busy ? tc("actions.saving") : tc("actions.save")}
                    </Button>
                    <Feedback error={result?.error} ok={result?.ok} />
                </div>
                {lowering.dialog}
            </CardBody>
        </Card>
    );
}

/** Something the next sign-in will ask for, and the button that prepares it. */
function Notice({ text, action, href }: { text: string; action: string; href: string }) {
    return (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <p className={cn(settingType.small, "min-w-0 text-warning-ink")}>{text}</p>
            <Button asChild variant="outline" size="sm" className="w-fit shrink-0">
                <Link href={href}>{action}</Link>
            </Button>
        </div>
    );
}
