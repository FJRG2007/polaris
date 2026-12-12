"use client";

/**
 * The small status icon on the sign-in screen and in Account > Security, and the
 * popover it opens: what this browser is, whether it hides ads (a local check,
 * informative only), whether it is a private window, whether it can hold a
 * device key or a passkey, how far the account trusts it, and how long this
 * sign-in lasts and why.
 *
 * Before sign-in there is no account to ask, so the trust level says so and the
 * length is what this browser would get.
 */

import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { detectPrivateMode } from "@/lib/session-risk/private-mode";
import { Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";
import { ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import {
    browserName,
    detectAdBlocker,
    deviceKeyCapable,
    passkeyCapable
} from "@/lib/session-risk/client";
import {
    PRIVATE_SESSION_MINUTES,
    RISK_SESSION_MINUTES,
    type DeviceTrustState,
    type SessionPolicyReason
} from "@polaris/core";

export interface RiskStatusView {
    readonly deviceState: DeviceTrustState | null;
    readonly sessionMinutes: number | null;
    readonly policyReasons: readonly SessionPolicyReason[];
    readonly level: string;
}

interface Local {
    browser: string;
    adBlocker: boolean | null;
    privateMode: boolean | null;
    deviceKey: boolean;
    passkey: boolean;
}

export interface RiskStatusProps {
    /** The signed-in session's standing; absent on the sign-in screen. */
    readonly status?: RiskStatusView | null;
    /** Before sign-in: the instance's own session ceiling in minutes, 0 for none. */
    readonly ceilingMinutes?: number;
    /** Starts open (tests and the rendered check). */
    readonly defaultOpen?: boolean;
}

/** What the sign-in screen expects this browser to get. */
export function expectedSignIn(
    privateMode: boolean | null,
    ceilingMinutes: number
): { minutes: number; reason: SessionPolicyReason } {
    const base = privateMode
        ? { minutes: PRIVATE_SESSION_MINUTES, reason: "private-mode" as const }
        : { minutes: RISK_SESSION_MINUTES, reason: "default" as const };
    return ceilingMinutes > 0 && ceilingMinutes < base.minutes
        ? { minutes: ceilingMinutes, reason: "profile" }
        : base;
}

export function RiskStatus({
    status = null,
    ceilingMinutes = 0,
    defaultOpen = false
}: RiskStatusProps) {
    const t = useTranslations("accountSecurity");
    const [local, setLocal] = useState<Local | null>(null);

    useEffect(() => {
        let live = true;
        void Promise.all([detectAdBlocker(), detectPrivateMode(), passkeyCapable()]).then(
            ([adBlocker, privateMode, passkey]) => {
                if (live)
                    setLocal({
                        browser: browserName(),
                        adBlocker,
                        privateMode,
                        deviceKey: deviceKeyCapable(),
                        passkey
                    });
            }
        );
        return () => {
            live = false;
        };
    }, []);

    const yesNo = (value: boolean | null | undefined) =>
        value === null || value === undefined
            ? t("sessionRisk.unknown")
            : value
              ? t("sessionRisk.yes")
              : t("sessionRisk.no");
    const duration = (minutes: number) =>
        minutes > 24 * 60 && minutes % (24 * 60) === 0
            ? t("sessionRisk.days", { count: minutes / (24 * 60) })
            : minutes % 60 === 0
              ? t("sessionRisk.hours", { count: minutes / 60 })
              : t("duration.minutes", { count: minutes });

    const signedIn = status !== null;
    const expected = expectedSignIn(local?.privateMode ?? null, ceilingMinutes);
    const minutes = signedIn ? (status.sessionMinutes ?? RISK_SESSION_MINUTES) : expected.minutes;
    const reason: SessionPolicyReason = signedIn
        ? (status.policyReasons[0] ?? "default")
        : expected.reason;
    const support = !local
        ? t("sessionRisk.unknown")
        : local.deviceKey && local.passkey
          ? t("sessionRisk.support.both")
          : local.deviceKey
            ? t("sessionRisk.support.deviceKey")
            : local.passkey
              ? t("sessionRisk.support.passkey")
              : t("sessionRisk.support.none");
    const trust =
        signedIn && status.deviceState
            ? t(`sessionRisk.trust.${status.deviceState}`)
            : t("sessionRisk.trust.signedOut");
    const Icon =
        signedIn && (status.level === "high" || status.deviceState === "flagged")
            ? ShieldAlert
            : signedIn
              ? ShieldCheck
              : ShieldQuestion;

    const rows: [string, string][] = [
        [t("sessionRisk.browser"), local?.browser ?? t("sessionRisk.unknown")],
        [t("sessionRisk.adBlocker"), local ? yesNo(local.adBlocker) : t("sessionRisk.unknown")],
        [t("sessionRisk.privateMode"), local ? yesNo(local.privateMode) : t("sessionRisk.unknown")],
        [t("sessionRisk.deviceSupport"), support],
        [t("sessionRisk.trustLevel"), trust],
        [t("sessionRisk.sessionLength"), duration(minutes)]
    ];

    return (
        <Popover defaultOpen={defaultOpen}>
            <PopoverTrigger
                type="button"
                aria-label={t("sessionRisk.open")}
                title={t("sessionRisk.open")}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <Icon className="size-4" aria-hidden />
            </PopoverTrigger>
            <PopoverContent align="end" className="space-y-3" data-testid="risk-status">
                <p className="text-sm font-medium">{t("sessionRisk.title")}</p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                    {rows.map(([label, value]) => (
                        <div key={label} className="contents">
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className="min-w-0 truncate text-right" title={value}>
                                {value}
                            </dd>
                        </div>
                    ))}
                </dl>
                <p className="text-xs text-muted-foreground">{t(`sessionRisk.why.${reason}`)}</p>
                <p className="text-xs text-muted-foreground">{t("sessionRisk.localNote")}</p>
            </PopoverContent>
        </Popover>
    );
}
