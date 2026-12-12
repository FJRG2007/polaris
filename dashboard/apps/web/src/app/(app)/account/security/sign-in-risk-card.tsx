/**
 * Sign-in risk (Account > Security): the risk engine's recent decisions on this
 * account, each with the reasons that produced it - what a sign-in scored and
 * how long it was allowed, every session it asked to confirm its owner again,
 * and every session it ended as stolen and why, with a way to sign in again. Read-only; the engine is lib/session-risk.
 */

import Link from "next/link";
import { getTranslations } from "@/lib/i18n/request";
import { Badge, Card, CardBody, cn, settingType } from "@polaris/ui";
import type { recentRiskDecisions } from "@/lib/session-risk/engine";

type Decision = Awaited<ReturnType<typeof recentRiskDecisions>>[number];

const REASON_KEYS = [
    "private-mode",
    "new-device",
    "flagged-device",
    "geo-jump",
    "network-jump",
    "fingerprint-drift",
    "concurrent-use",
    "rotor-missing",
    "device-key-lost",
    "extension-attested",
    "token-reuse",
    "platform",
    "device-key"
] as const;

const POLICY_KEYS = [
    "default",
    "private-mode",
    "new-device",
    "flagged-device",
    "elevated-risk",
    "high-risk",
    "profile",
    "account-limit"
] as const;

function known<T extends string>(list: readonly T[], value: string | undefined): value is T {
    return value !== undefined && (list as readonly string[]).includes(value);
}

export async function SignInRiskCard({ decisions }: { decisions: readonly Decision[] }) {
    const t = await getTranslations("accountSecurity");
    const reasonLabel = (code: string) => (known(REASON_KEYS, code) ? t(`sessionRisk.reasons.${code}`) : code);
    const length = (minutes: number) =>
        minutes > 1440 && minutes % 1440 === 0
            ? t("sessionRisk.days", { count: minutes / 1440 })
            : t("sessionRisk.hours", { count: Math.max(1, Math.round(minutes / 60)) });
    return (
        <Card id="sign-in-risk" className="scroll-mt-20">
            <CardBody className="flex flex-col gap-3">
                <div className="min-w-0">
                    <h2 className={cn("font-medium", settingType.title)}>{t("sessionRisk.card.title")}</h2>
                    <p className={settingType.hint}>{t("sessionRisk.card.description")}</p>
                </div>
                {decisions.length === 0 ? (
                    <p className={settingType.hint}>{t("sessionRisk.card.empty")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {decisions.map((decision) => {
                            const reasons = decision.kind === "revoked" && decision.breach ? [decision.breach] : decision.reasons;
                            return (
                                <li key={decision.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Badge variant={decision.kind === "revoked" ? "danger" : "neutral"}>
                                                {decision.kind === "revoked"
                                                    ? t("sessionRisk.card.revoked")
                                                    : decision.kind === "asked"
                                                      ? t("sessionRisk.card.asked")
                                                      : t("sessionRisk.card.signedIn")}
                                            </Badge>
                                            <time className={settingType.hint} dateTime={decision.at}>
                                                {new Date(decision.at).toLocaleString()}
                                            </time>
                                            {decision.sessionMinutes ? (
                                                <span className={settingType.hint}>
                                                    {t("sessionRisk.sessionLength")}: {length(decision.sessionMinutes)}
                                                </span>
                                            ) : null}
                                        </div>
                                        {reasons.length > 0 ? (
                                            <p className={cn(settingType.hint, "mt-1 break-words")}>{reasons.map(reasonLabel).join(", ")}</p>
                                        ) : null}
                                        {known(POLICY_KEYS, decision.policy[0]) && decision.kind === "signed-in" ? (
                                            <p className={cn(settingType.hint, "mt-1")}>{t(`sessionRisk.why.${decision.policy[0]}`)}</p>
                                        ) : null}
                                    </div>
                                    {decision.kind === "revoked" ? (
                                        <Link href="/oauth/login" className="shrink-0 text-sm font-medium text-primary hover:underline">
                                            {t("sessionRisk.card.signInAgain")}
                                        </Link>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}
