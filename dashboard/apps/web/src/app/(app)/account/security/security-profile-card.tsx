"use client";

/**
 * Account > Security, the security profile: what this account is held to, by
 * whom, what that asks of the person at their next sign-in, and the button that
 * gets them ready for it. They can raise it above the instance's, never drop
 * below it.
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
    SECURITY_PROFILE_RULES,
    securityProfileRank,
    type SecurityProfileChoice,
    type SecurityProfileLevel
} from "@polaris/core";

const PASSKEYS_PATH = "/account/security/passkeys";
const TWO_FACTOR_PATH = "/account/security/two-factor";

export interface SecurityProfileState {
    /** The level the account is held to, or "off". */
    effective: SecurityProfileChoice;
    /** The instance's level, the floor the account cannot go under. */
    instance: SecurityProfileChoice;
    /** Whether the instance's profile is the one in force (rather than the account's own). */
    fromInstance: boolean;
    /** This session was opened before the profile was in force. */
    sessionPredates: boolean;
    hasTwoFactor: boolean;
    hasPasskey: boolean;
    /** The instance asks for the second step on every sign-in: the account cannot turn it off. */
    instanceAlwaysAsk: boolean;
    /** The account asks for it on every sign-in of its own. */
    ownAlwaysAsk: boolean;
}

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
    const [choice, setChoice] = useState<SecurityProfileChoice>(state.effective);
    const savedAlwaysAsk = state.instanceAlwaysAsk || state.ownAlwaysAsk;
    const [alwaysAsk, setAlwaysAsk] = useState(savedAlwaysAsk);
    const changed = choice !== state.effective || alwaysAsk !== savedAlwaysAsk;
    const lowering = useStepUpGate("account-profile");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ error?: string; ok?: string } | null>(null);

    const active = state.effective === "off" ? null : (state.effective as SecurityProfileLevel);
    const floor = securityProfileRank(state.instance);

    function unavailable(option: SecurityProfileChoice): string | null {
        if (lock) return lock.reason;
        if (securityProfileRank(option) < floor) {
            return t("profile.instanceFloor", {
                level: tp(`securityProfile.levels.${state.instance}`)
            });
        }
        if (securityProfileRank(option) <= securityProfileRank(state.effective)) return null;
        if (!state.hasTwoFactor) return t("profile.needsSecondFactor");
        if (option === "maximum" && !state.hasPasskey) return t("profile.needsKey");
        return null;
    }

    async function save() {
        setBusy(true);
        setResult(null);
        const response: { error?: string; ok?: string } | null = await lowering.run(() =>
            setOwnSecurityProfileAction({
                level: choice,
                ...(alwaysAsk !== savedAlwaysAsk ? { alwaysAsk } : {})
            }).catch((): { error?: string; ok?: string } => ({ error: t("errors.unreadable") }))
        );
        setBusy(false);
        setResult(response);
        if (response && !response.error) router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex min-w-0 items-start gap-2">
                    <ShieldCheck
                        className="mt-0.5 size-4 shrink-0 text-foreground-subtle"
                        aria-hidden
                    />
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("profile.title")}</h2>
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
                {active && !state.hasTwoFactor ? (
                    <Notice
                        text={t("profile.owesSecondFactor")}
                        action={t("profile.setUpSecondFactor")}
                        href={TWO_FACTOR_PATH}
                    />
                ) : null}
                {active && SECURITY_PROFILE_RULES[active].phishingResistant && !state.hasPasskey ? (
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
                    alwaysAsk={{
                        value: alwaysAsk,
                        onChange: (next) => {
                            setResult(null);
                            setAlwaysAsk(next);
                        },
                        hint: t("profile.alwaysAskHint"),
                        locked: lock
                            ? lock.reason
                            : state.instanceAlwaysAsk
                              ? t("profile.alwaysAskByInstance")
                              : !state.hasTwoFactor && !state.ownAlwaysAsk
                                ? t("profile.needsSecondFactor")
                                : null
                    }}
                />
                <div className="flex flex-wrap items-center gap-3">
                    <Button
                        onClick={() => void save()}
                        disabled={!changed || busy || lock !== undefined}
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
