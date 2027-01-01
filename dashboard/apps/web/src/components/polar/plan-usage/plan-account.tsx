"use client";

/**
 * One account's meters, for any screen that shows an account: each window with
 * its bar and time to its reset, what is left or spent beyond the plan, the
 * offers running on it and, for Codex, its reset credits.
 */

import { useState } from "react";
import { Gift } from "lucide-react";
import { ResetDialog } from "./reset-dialog";
import { IntegrationLogo } from "@/components/logos";
import { Button, cn, settingType } from "@polaris/ui";
import * as shape from "@/lib/polar/plan-usage/shape";
import { useNow, usePlanShows } from "./use-plan-usage";
import { useDisplayFormat } from "@/components/display-format";
import { promotionsFor } from "@/lib/polar/plan-usage/promotions";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

type T = ReturnType<typeof useTranslations<"polar">>;

export const TONE_BAR: Record<shape.PlanTone, string> = {
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-danger"
};

/** A rounded bar, its fill moving when the figure changes. No figure, no fill. */
export function Meter({
    percent,
    fill,
    label,
    className
}: {
    percent: number | null;
    fill: string;
    label: string;
    className?: string;
}) {
    return (
        <span
            role="meter"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className={cn("block h-1.5 overflow-hidden rounded-full bg-foreground/10", className)}
        >
            {percent === null ? null : (
                <span
                    className={cn(
                        "block h-full rounded-full transition-[width] duration-300",
                        fill
                    )}
                    style={{ width: `${percent}%` }}
                />
            )}
        </span>
    );
}

/** "2 d 3 h", "2 h 5 m" or "5 m". */
export function timeLeft(t: T, until: number, now: number): string {
    const { days, hours, minutes } = shape.countdown(until, now);
    if (days > 0) return t("planUsage.duration.days", { days, hours });
    if (hours > 0) return t("planUsage.duration.hours", { hours, minutes });
    return t("planUsage.duration.minutes", { minutes });
}

export function windowName(t: T, window: Pick<shape.PlanWindow, "kind" | "label">): string {
    if (window.kind === "model-weekly")
        return t("planUsage.window.modelWeekly", { model: window.label ?? "" });
    const base = t(
        `planUsage.window.${window.kind === "session" ? "session" : window.kind === "weekly" ? "weekly" : "monthly"}`
    );
    if (!window.label) return base;
    const allowance =
        window.label === "premium" || window.label === "chat" || window.label === "completions"
            ? t(`planUsage.allowance.${window.label}`)
            : window.label;
    return `${base} - ${allowance}`;
}

/** The line that says why figures are missing or old, or null when they are current. */
export function statusLine(
    t: T,
    account: shape.PlanAccountUsage,
    now: number
): { text: string; tone: "muted" | "danger" } | null {
    const { status, readAt, windows, balances } = account.reading;
    const empty = windows.length === 0 && balances.length === 0;
    if (status === "signed-out") return { text: t("planUsage.status.signedOut"), tone: "danger" };
    if (status === "no-access")
        return {
            text: t(
                account.provider === "claude"
                    ? "planUsage.status.claudeWaits"
                    : "planUsage.status.noAccess"
            ),
            tone: "muted"
        };
    if (status === "rate-limited" || status === "error")
        return {
            text: t(empty ? "planUsage.status.failed" : "planUsage.status.stale"),
            tone: empty ? "danger" : "muted"
        };
    if (status === "pending") return { text: t("planUsage.status.pending"), tone: "muted" };
    if (empty) return { text: t("planUsage.status.nothing"), tone: "muted" };
    if (readAt !== null && now - readAt > shape.STALE_AFTER_MS)
        return {
            text: t("planUsage.status.old", { time: timeLeft(t, now, readAt) }),
            tone: "muted"
        };
    return null;
}

export function money(locale: string, amount: number, currency: string): string {
    try {
        return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
    } catch {
        return `${amount.toFixed(2)} ${currency}`;
    }
}

export function PromotionLines({ account, now }: { account: shape.PlanAccountUsage; now: number }) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const format = useDisplayFormat();
    const running = promotionsFor(account.provider, account.reading.plan, now);
    return (
        <>
            {running.map((promo) => {
                // The day the provider announced, in its own zone; the exact
                // moment in the reader's on hover.
                const date = new Intl.DateTimeFormat(locale, {
                    month: "long",
                    day: "numeric",
                    timeZone: promo.timeZone
                }).format(promo.end);
                return (
                    <p
                        key={promo.id}
                        className={cn(settingType.small, "flex items-start gap-1.5 text-success")}
                    >
                        <Gift className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <a
                            href={promo.url}
                            target="_blank"
                            rel="noreferrer"
                            className="min-w-0 hover:underline"
                            title={t("planUsage.promo.ends", {
                                at: format.dateTime(new Date(promo.end).toISOString())
                            })}
                        >
                            {t(
                                promo.planUnknown
                                    ? "planUsage.promo.paidPlans"
                                    : "planUsage.promo.line",
                                {
                                    times: promo.multiplier,
                                    date
                                }
                            )}
                        </a>
                    </p>
                );
            })}
            {account.reading.notice ? (
                <p className={cn(settingType.small, "text-success")}>{account.reading.notice}</p>
            ) : null}
        </>
    );
}

export function PlanAccountMeters({
    account,
    onChanged,
    header = true,
    action
}: {
    account: shape.PlanAccountUsage;
    /** Read the figures again after a reset was spent. */
    onChanged: () => void;
    header?: boolean;
    /** A control beside the account's name. */
    action?: React.ReactNode;
}) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const numberLocale = useDisplayFormat().numberLocale;
    const now = useNow();
    const [shows] = usePlanShows();
    const [resetting, setResetting] = useState(false);
    const { reading } = account;
    const line = statusLine(t, account, now);
    const provider = shape.PLAN_PROVIDER_NAMES[account.provider];
    const credits = reading.resetCredits;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {header ? (
                <div className="flex min-w-0 items-center gap-2">
                    <span className="flex size-5 shrink-0 items-center justify-center rounded border border-border">
                        <IntegrationLogo
                            slug={shape.PLAN_PROVIDER_LOGOS[account.provider]}
                            className="size-3"
                        />
                    </span>
                    <span
                        className="min-w-0 truncate text-sm font-medium text-foreground"
                        title={account.name || provider}
                    >
                        {account.name || provider}
                    </span>
                    <span className={cn(settingType.hint, "min-w-0 shrink truncate capitalize")}>
                        {[account.name ? provider : null, reading.plan?.replace(/[_-]+/g, " ")]
                            .filter(Boolean)
                            .join(" - ")}
                    </span>
                    {action ? <span className="ms-auto shrink-0">{action}</span> : null}
                </div>
            ) : null}
            {reading.windows.map((raw) => {
                const window = shape.liveWindow(raw, now);
                const used = window.usedPercent;
                const shown = used === null ? null : shape.shownPercent(used, shows);
                const name = windowName(t, window);
                return (
                    <div key={shape.windowKey(window)} className="flex min-w-0 flex-col gap-1">
                        <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                            <span className="min-w-0 truncate text-foreground" title={name}>
                                {name}
                            </span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                                {shown === null
                                    ? ""
                                    : t(shows === "left" ? "planUsage.left" : "planUsage.used", {
                                          percent: shown
                                      })}
                            </span>
                        </div>
                        <Meter
                            percent={shown}
                            fill={used === null ? "" : TONE_BAR[shape.toneOf(used)]}
                            label={name}
                        />
                        {window.resetsAt === null ? null : (
                            <p className="text-[11px] leading-4 text-muted-foreground">
                                {t("planUsage.resetsIn", {
                                    time: timeLeft(t, window.resetsAt, now)
                                })}
                            </p>
                        )}
                    </div>
                );
            })}
            {reading.balances.map((balance) => (
                <p
                    key={balance.currency ?? "credits"}
                    className="flex min-w-0 flex-wrap justify-between gap-x-2 text-xs"
                >
                    <span className="text-foreground">{t("planUsage.balance")}</span>
                    <span className="tabular-nums text-muted-foreground">
                        {balance.unlimited
                            ? t("planUsage.unlimited")
                            : balance.currency
                              ? money(numberLocale ?? locale, balance.amount, balance.currency)
                              : t("planUsage.credits", { count: Math.round(balance.amount) })}
                        {balance.currency && balance.toppedUp !== null && balance.granted !== null
                            ? ` (${t("planUsage.balanceParts", {
                                  toppedUp: money(
                                      numberLocale ?? locale,
                                      balance.toppedUp,
                                      balance.currency
                                  ),
                                  granted: money(
                                      numberLocale ?? locale,
                                      balance.granted,
                                      balance.currency
                                  )
                              })})`
                            : ""}
                    </span>
                </p>
            ))}
            {reading.spend && reading.spend.used !== null ? (
                <p className="flex min-w-0 flex-wrap justify-between gap-x-2 text-xs">
                    <span className="text-foreground">{t("planUsage.extra")}</span>
                    <span className="tabular-nums text-muted-foreground">
                        {reading.spend.limit === null
                            ? money(
                                  numberLocale ?? locale,
                                  reading.spend.used,
                                  reading.spend.currency
                              )
                            : t("planUsage.spentOf", {
                                  spent: money(
                                      numberLocale ?? locale,
                                      reading.spend.used,
                                      reading.spend.currency
                                  ),
                                  limit: money(
                                      numberLocale ?? locale,
                                      reading.spend.limit,
                                      reading.spend.currency
                                  )
                              })}
                    </span>
                </p>
            ) : null}
            {credits && credits.available > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="min-w-0 text-foreground">
                        {t("planUsage.reset.available", { count: credits.available })}
                        {credits.nextExpiresAt ? (
                            <span className="text-muted-foreground">
                                {" - "}
                                {t("planUsage.reset.expiresIn", {
                                    time: timeLeft(t, credits.nextExpiresAt, now)
                                })}
                            </span>
                        ) : null}
                    </span>
                    <Button size="sm" variant="outline" onClick={() => setResetting(true)}>
                        {t("planUsage.reset.use")}
                    </Button>
                </div>
            ) : null}
            <PromotionLines account={account} now={now} />
            {line ? (
                <p
                    className={cn(
                        "text-[11px] leading-4",
                        line.tone === "danger" ? "text-danger" : "text-muted-foreground"
                    )}
                >
                    {line.text}
                </p>
            ) : null}
            {resetting && credits ? (
                <ResetDialog
                    accountId={account.id}
                    credits={credits}
                    onClose={() => setResetting(false)}
                    onDone={onChanged}
                />
            ) : null}
        </div>
    );
}
