"use client";

/**
 * Admin > Security, the instance's security profile: the profiles side by
 * side, and Save. Lowering one goes through the same risk dialog and fresh proof
 * as lowering any other protection on this screen.
 */

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveSecurityProfileAction } from "./profile-actions";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Feedback } from "@/app/(app)/account/security/setting-card";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { RiskAcceptanceDialog } from "@/components/risk-acceptance-dialog";
import { SecurityProfilePicker } from "@/components/security-profile-picker";
import {
    SECURITY_PROFILE_RULES,
    securityProfileRank,
    type SecurityProfileChoice
} from "@polaris/core";

/** Where an administrator adds the key the levels from Maximum up need them to hold. */
const PASSKEYS_PATH = "/account/security/passkeys";

/** Whether a level asks every new sign-in for a passkey or a security key. */
const needsKey = (level: SecurityProfileChoice) =>
    level !== "off" && SECURITY_PROFILE_RULES[level].phishingResistant;

export function SecurityProfileCard({
    current,
    ownKey,
    alwaysAsk: savedAlwaysAsk = false
}: {
    current: SecurityProfileChoice;
    /** Whether the administrator holds a passkey, which the levels from Maximum up need. */
    ownKey: boolean;
    /** Whether the instance asks for the second step on every sign-in. */
    alwaysAsk?: boolean;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const router = useRouter();
    const [choice, setChoice] = useState<SecurityProfileChoice>(current);
    const [alwaysAsk, setAlwaysAsk] = useState(savedAlwaysAsk);
    const changed = choice !== current || alwaysAsk !== savedAlwaysAsk;
    const lowers =
        securityProfileRank(choice) < securityProfileRank(current) ||
        (savedAlwaysAsk && !alwaysAsk);
    const [askingLower, setAskingLower] = useState(false);
    const lowering = useStepUpGate("lower-security");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ error?: string; ok?: string } | null>(null);

    async function save(acceptRisk: boolean) {
        setBusy(true);
        setResult(null);
        const response: { error?: string; ok?: string } | null = await lowering.run(() =>
            saveSecurityProfileAction({ level: choice, alwaysAsk, acceptRisk }).catch(
                (): { error?: string; ok?: string } => ({ error: t("security.errors.saveFailed") })
            )
        );
        setBusy(false);
        setResult(response);
        if (response && !response.error) router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">{t("security.profile.title")}</h2>
                    <p className={settingType.hint}>{t("security.profile.hint")}</p>
                </div>
                <SecurityProfilePicker
                    value={choice}
                    label={t("security.profile.title")}
                    onChange={(next) => {
                        setResult(null);
                        setChoice(next);
                    }}
                    unavailable={(option) =>
                        needsKey(option) && !ownKey && !needsKey(current)
                            ? t("security.profile.needOwnKey")
                            : null
                    }
                    alwaysAsk={{
                        value: alwaysAsk,
                        onChange: (next) => {
                            setResult(null);
                            setAlwaysAsk(next);
                        },
                        hint: t("security.profile.alwaysAskHint"),
                        locked: null
                    }}
                />
                {!ownKey && !needsKey(current) ? (
                    <Button asChild variant="outline" size="sm" className="w-fit">
                        <Link href={PASSKEYS_PATH}>{t("security.profile.addKey")}</Link>
                    </Button>
                ) : null}
                <p className={cn(settingType.hint)}>{t("security.profile.applies")}</p>
                <div className="flex flex-wrap items-center gap-3">
                    <Button
                        onClick={() => {
                            if (lowers) setAskingLower(true);
                            else void save(false);
                        }}
                        disabled={!changed || busy}
                    >
                        {busy ? tc("actions.saving") : tc("actions.save")}
                    </Button>
                    <Feedback error={result?.error} ok={result?.ok} />
                </div>
                {lowering.dialog}
                <RiskAcceptanceDialog
                    open={askingLower}
                    copy={{
                        title: t("security.lower.risk.title"),
                        description: t("security.lower.risk.description"),
                        accept: t("security.lower.risk.accept"),
                        keep: t("security.lower.risk.keep"),
                        confirm: t("security.lower.risk.confirm")
                    }}
                    onKeep={() => setAskingLower(false)}
                    onAccept={() => {
                        setAskingLower(false);
                        void save(true);
                    }}
                />
            </CardBody>
        </Card>
    );
}
