/**
 * Sign-in risk (Account > Security): the risk engine's recent decisions on this
 * account, each with the reasons that produced it - what a sign-in scored and
 * how long it was allowed, every session it asked to confirm its owner again,
 * and every session it ended as stolen and why, with a way to review the account's
 * sessions. Read-only; the engine is lib/session-risk.
 */

import Link from "next/link";
import { getTranslations } from "@/lib/i18n/request";
import { getDisplayFormat } from "@/lib/display-prefs-service";
import { Badge, Card, CardBody, cn, settingType } from "@polaris/ui";
import type { recentRiskDecisions } from "@/lib/session-risk/engine";
import { SESSION_POLICY_REASONS, SESSION_RISK_BREACHES, SESSION_RISK_SIGNALS } from "@polaris/core";

type Decision = Awaited<ReturnType<typeof recentRiskDecisions>>[number];

const REASON_KEYS = [...SESSION_RISK_SIGNALS, ...SESSION_RISK_BREACHES] as const;

const POLICY_KEYS = SESSION_POLICY_REASONS;

function known<T extends string>(list: readonly T[], value: string | undefined): value is T {
    return value !== undefined && (list as readonly string[]).includes(value);
}

export async function SignInRiskCard({ decisions }: { decisions: readonly Decision[] }) {
    const [t, format] = await Promise.all([getTranslations("accountSecurity"), getDisplayFormat()]);
    const reasonLabel = (code: string) =>
        known(REASON_KEYS, code) ? t(`sessionRisk.reasons.${code}`) : code;
    const length = (minutes: number) =>
        minutes > 1440 && minutes % 1440 === 0
            ? t("sessionRisk.days", { count: minutes / 1440 })
            : t("sessionRisk.hours", { count: Math.max(1, Math.round(minutes / 60)) });
    return (
        <Card id="sign-in-risk" className="scroll-mt-20">
            <CardBody className="flex flex-col gap-3">
                <div className="min-w-0">
                    <h2 className={cn("font-medium", settingType.title)}>
                        {t("sessionRisk.card.title")}
                    </h2>
                    <p className={settingType.hint}>{t("sessionRisk.card.description")}</p>
                </div>
                {decisions.length === 0 ? (
                    <p className={settingType.hint}>{t("sessionRisk.card.empty")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {decisions.map((decision) => {
                            const reasons =
                                decision.kind === "revoked" && decision.breach
                                    ? [decision.breach]
                                    : decision.reasons;
                            return (
                                <li
                                    key={decision.id}
                                    className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2"
                                >
                                    <div className="min-w-0 flex-1 basis-48">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Badge
                                                variant={
                                                    decision.kind === "revoked"
                                                        ? "danger"
                                                        : "neutral"
                                                }
                                            >
                                                {decision.kind === "revoked"
                                                    ? t("sessionRisk.card.revoked")
                                                    : decision.kind === "asked"
                                                      ? t("sessionRisk.card.asked")
                                                      : t("sessionRisk.card.signedIn")}
                                            </Badge>
                                            <time
                                                className={settingType.hint}
                                                dateTime={decision.at}
                                            >
                                                {format.dateTime(decision.at)}
                                            </time>
                                            {decision.sessionMinutes ? (
                                                <span className={settingType.hint}>
                                                    {t("sessionRisk.sessionLength")}:{" "}
                                                    {length(decision.sessionMinutes)}
                                                </span>
                                            ) : null}
                                        </div>
                                        {reasons.length > 0 ? (
                                            <p className={cn(settingType.hint, "mt-1 break-words")}>
                                                {reasons.map(reasonLabel).join(", ")}
                                            </p>
                                        ) : null}
                                        {known(POLICY_KEYS, decision.policy[0]) &&
                                        decision.kind === "signed-in" ? (
                                            <p className={cn(settingType.hint, "mt-1")}>
                                                {t(`sessionRisk.why.${decision.policy[0]}`)}
                                            </p>
                                        ) : null}
                                    </div>
                                    {decision.kind === "revoked" ? (
                                        <Link
                                            href="/account/sessions"
                                            className={cn(
                                                settingType.title,
                                                "shrink-0 font-medium text-primary hover:underline"
                                            )}
                                        >
                                            {t("sessionRisk.card.reviewSessions")}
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
