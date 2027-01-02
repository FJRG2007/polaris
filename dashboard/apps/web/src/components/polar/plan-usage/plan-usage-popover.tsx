"use client";

/**
 * Plan usage in Polar's top bar: a small meter of the account closest to its
 * limit, opening the list of every account with a way to switch the open Code
 * session to another one. Nothing linked draws nothing.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { fromWire } from "@/lib/app-bundles/wire";
import { IntegrationLogo } from "@/components/logos";
import { MoreHorizontal, RotateCw } from "lucide-react";
import { settingsSection } from "@/lib/polar/settings-path";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Skeleton,
    cn
} from "@polaris/ui";
import * as shape from "@/lib/polar/plan-usage/shape";
import { useDisplayFormat } from "@/components/display-format";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { useNow, usePlanShows, usePlanUsage } from "./use-plan-usage";
import {
    Meter,
    PromotionLines,
    TONE_BAR,
    money,
    statusLine,
    timeLeft,
    windowName
} from "./plan-account";

/** The accounts of the open Code session, when there is one to switch. */
interface Switchable {
    readonly current: string | null;
    readonly ids: ReadonlySet<string>;
}

async function post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return fromWire(((await response.json()) as { value?: unknown }).value) as T;
}

/** The account the bar draws: the session's own, else the fullest. Pure. */
export function barAccount(
    accounts: readonly shape.PlanAccountUsage[],
    current: string | null,
    now: number
): { account: shape.PlanAccountUsage; window: shape.PlanWindow } | null {
    let found: { account: shape.PlanAccountUsage; window: shape.PlanWindow } | null = null;
    for (const account of accounts) {
        const window = shape.tightestWindow(account.reading.windows, now);
        if (!window) continue;
        if (account.id === current) return { account, window };
        if (!found || (window.usedPercent ?? 0) > (found.window.usedPercent ?? 0))
            found = { account, window };
    }
    return found;
}

/** Accounts the bottom bar has room for; the rest are in the list it opens. */
const IN_BAR = 5;

export function PlanUsagePopover({
    sessionId = null,
    bar: inBar = false
}: {
    sessionId?: string | null;
    /** In the bar along the bottom: every account's figure, one after another. */
    bar?: boolean;
}) {
    const t = useTranslations("polar");
    const now = useNow();
    const locale = useLocale();
    const numberLocale = useDisplayFormat().numberLocale;
    const [shows, setShows] = usePlanShows();
    const { accounts, failed, refreshing, refresh } = usePlanUsage();
    const [open, setOpen] = useState(false);
    const [switchable, setSwitchable] = useState<Switchable | null>(null);
    const [switching, setSwitching] = useState<string | null>(null);
    const [switchError, setSwitchError] = useState<string | null>(null);

    useEffect(() => {
        setSwitchable(null);
        setSwitchError(null);
    }, [sessionId]);

    // Asked before the list is opened too: the bar draws the session's own
    // account, and only this says which one that is.
    useEffect(() => {
        if (!sessionId) return;
        let live = true;
        void post<
            { current: string | null; accounts: { id: string }[] } | { error: string } | null
        >("/api/polar/code/accounts", { sessionId })
            .then((answer) => {
                if (live && answer && !("error" in answer))
                    setSwitchable({
                        current: answer.current,
                        ids: new Set(answer.accounts.map((entry) => entry.id))
                    });
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [sessionId, open]);

    // No account to show and nothing on the way: the bar stays as it was.
    if (accounts !== null && accounts.length === 0) return null;
    if (accounts === null && failed) return null;

    const bar = accounts ? barAccount(accounts, switchable?.current ?? null, now) : null;
    const used = bar?.window.usedPercent ?? null;
    const shown = used === null ? null : shape.shownPercent(used, shows);
    const stale =
        bar?.account.reading.readAt != null &&
        now - bar.account.reading.readAt > shape.STALE_AFTER_MS;
    const blocked = used !== null && Math.round(used) >= 100;
    const short = bar
        ? t(
              `planUsage.short.${bar.window.kind === "session" ? "session" : bar.window.kind === "weekly" ? "weekly" : "monthly"}`
          )
        : "";

    const use = (id: string) => {
        if (!sessionId || !switchable) return;
        const before = switchable;
        setSwitching(id);
        setSwitchError(null);
        setSwitchable({ ...before, current: id });
        void post<{ error?: string }>("/api/polar/code/account", { sessionId, accountId: id })
            .then((answer) => {
                if (answer?.error) throw new Error(answer.error);
            })
            .catch((error: unknown) => {
                setSwitchable(before);
                const message =
                    error instanceof Error && !error.message.startsWith("/api/")
                        ? error.message
                        : null;
                setSwitchError(message ?? t("planUsage.switchFailed"));
            })
            .finally(() => setSwitching(null));
    };

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={t("planUsage.title")}
                    title={
                        bar && shown !== null
                            ? `${shape.PLAN_PROVIDER_NAMES[bar.account.provider]} - ${windowName(t, bar.window)}: ${t(
                                  shows === "left" ? "planUsage.left" : "planUsage.used",
                                  { percent: shown }
                              )}`
                            : t("planUsage.title")
                    }
                    className={cn(
                        "flex shrink-0 items-center rounded-md transition-colors hover:text-foreground",
                        inBar
                            ? "h-5 min-w-0 gap-3 px-1 text-[0.6875rem] text-foreground hover:bg-foreground/[0.08]"
                            : "h-7 gap-1.5 px-1.5 text-xs text-muted-foreground hover:bg-muted",
                        !inBar && (blocked || stale) && "opacity-60"
                    )}
                >
                    {accounts === null ? (
                        <Skeleton className="h-1.5 w-12" />
                    ) : inBar ? (
                        <>
                            <span className="text-muted-foreground">
                                {t(shows === "left" ? "planUsage.barLeft" : "planUsage.barUsed")}
                            </span>
                            {accounts.slice(0, IN_BAR).map((account) => {
                                const percent =
                                    shape.tightestWindow(account.reading.windows, now)
                                        ?.usedPercent ?? null;
                                return (
                                    <span
                                        key={account.id}
                                        title={
                                            account.name ||
                                            shape.PLAN_PROVIDER_NAMES[account.provider]
                                        }
                                        className="flex items-center gap-1 tabular-nums"
                                    >
                                        <IntegrationLogo
                                            slug={shape.PLAN_PROVIDER_LOGOS[account.provider]}
                                            className="size-3 shrink-0"
                                        />
                                        {percent === null
                                            ? "-"
                                            : `${shape.shownPercent(percent, shows)}%`}
                                    </span>
                                );
                            })}
                        </>
                    ) : (
                        <>
                            <IntegrationLogo
                                slug={
                                    shape.PLAN_PROVIDER_LOGOS[
                                        (bar?.account ?? accounts[0]!).provider
                                    ]
                                }
                                className="size-3.5 shrink-0"
                            />
                            <span className="hidden sm:inline">{short}</span>
                            <Meter
                                percent={shown}
                                fill="bg-muted-foreground"
                                label={t("planUsage.title")}
                                className="w-12"
                            />
                            {shown === null ? null : <span className="tabular-nums">{shown}%</span>}
                            {stale ? (
                                <span aria-label={t("planUsage.status.staleMark")}>*</span>
                            ) : null}
                        </>
                    )}
                </button>
            </PopoverTrigger>
            <PopoverContent
                align={inBar ? "start" : "end"}
                className="flex max-h-[min(32rem,80dvh)] w-[440px] max-w-[calc(100vw-1rem)] flex-col p-0"
            >
                <div className="flex items-start gap-2 px-3.5 pb-2 pt-3">
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-foreground">
                            {t("planUsage.title")}
                        </p>
                        <p className="text-[11px] leading-4 text-muted-foreground">
                            {t("planUsage.note")}
                        </p>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        aria-label={t("planUsage.refresh")}
                        title={t("planUsage.refresh")}
                        disabled={refreshing}
                        onClick={refresh}
                    >
                        <RotateCw
                            className={cn(
                                "size-3.5",
                                refreshing && "animate-spin motion-reduce:animate-none"
                            )}
                        />
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="size-7 shrink-0"
                                aria-label={t("planUsage.options")}
                                title={t("planUsage.options")}
                            >
                                <MoreHorizontal className="size-3.5" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-60">
                            <DropdownMenuItem
                                onSelect={() => setShows(shows === "left" ? "used" : "left")}
                            >
                                {t(shows === "left" ? "planUsage.showUsed" : "planUsage.showLeft")}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {accounts === null ? (
                        <div
                            className="flex flex-col gap-3 border-t border-border/70 px-3.5 py-3"
                            aria-busy="true"
                        >
                            <Skeleton className="h-5 w-full" />
                            <Skeleton className="h-5 w-full" />
                        </div>
                    ) : (
                        accounts.map((account) => {
                            const window = shape.tightestWindow(account.reading.windows, now);
                            const value = window?.usedPercent ?? null;
                            const percent =
                                value === null ? null : shape.shownPercent(value, shows);
                            const line = statusLine(t, account, now);
                            const name =
                                account.name || shape.PLAN_PROVIDER_NAMES[account.provider];
                            const current = switchable?.current === account.id;
                            return (
                                <div
                                    key={account.id}
                                    className="border-t border-border/70 px-3.5 py-2.5"
                                >
                                    <div className="flex min-w-0 items-center gap-2.5">
                                        <span className="flex size-5 shrink-0 items-center justify-center rounded border border-border">
                                            <IntegrationLogo
                                                slug={shape.PLAN_PROVIDER_LOGOS[account.provider]}
                                                className="size-3"
                                            />
                                        </span>
                                        <span
                                            className="min-w-0 truncate text-[13px] font-medium text-foreground"
                                            title={name}
                                        >
                                            {name}
                                        </span>
                                        <span className="min-w-0 truncate text-[11px] capitalize text-muted-foreground hidden sm:inline">
                                            {account.reading.plan?.replace(/[_-]+/g, " ")}
                                        </span>
                                        {percent === null ? (
                                            <span className="ms-auto" />
                                        ) : (
                                            <>
                                                <Meter
                                                    percent={percent}
                                                    fill={TONE_BAR[shape.toneOf(value!)]}
                                                    label={name}
                                                    className="ms-auto h-[5px] w-[30px] shrink-0"
                                                />
                                                <span className="w-9 shrink-0 text-end text-xs tabular-nums text-foreground">
                                                    {percent}%
                                                </span>
                                            </>
                                        )}
                                        {window === null &&
                                        account.reading.balances[0]?.currency ? (
                                            <span className="shrink-0 text-xs tabular-nums text-foreground">
                                                {money(
                                                    numberLocale ?? locale,
                                                    account.reading.balances[0].amount,
                                                    account.reading.balances[0].currency
                                                )}
                                            </span>
                                        ) : null}
                                    </div>
                                    <div className="flex min-w-0 flex-col gap-0.5 ps-[30px] pt-1 text-[11px] leading-4 text-muted-foreground">
                                        {account.reading.windows.map((raw) => {
                                            const own = shape.liveWindow(raw, now);
                                            return (
                                                <p
                                                    key={shape.windowKey(own)}
                                                    className="flex min-w-0 justify-between gap-2"
                                                >
                                                    <span className="min-w-0 truncate">
                                                        {windowName(t, own)}
                                                    </span>
                                                    <span className="shrink-0 tabular-nums">
                                                        {own.usedPercent === null
                                                            ? ""
                                                            : `${shape.shownPercent(own.usedPercent, shows)}%`}
                                                        {own.resetsAt === null
                                                            ? ""
                                                            : ` - ${timeLeft(t, own.resetsAt, now)}`}
                                                    </span>
                                                </p>
                                            );
                                        })}
                                        {line ? (
                                            <p
                                                className={cn(
                                                    line.tone === "danger" && "text-danger"
                                                )}
                                            >
                                                {line.text}
                                            </p>
                                        ) : null}
                                        <PromotionLines account={account} now={now} />
                                        {account.reading.resetCredits?.available ? (
                                            <Link
                                                href={settingsSection("usage")}
                                                className="text-foreground underline"
                                            >
                                                {t("planUsage.reset.available", {
                                                    count: account.reading.resetCredits.available
                                                })}
                                            </Link>
                                        ) : null}
                                        {current ? (
                                            <p className="text-foreground">
                                                {t("planUsage.inSession")}
                                            </p>
                                        ) : switchable?.ids.has(account.id) ? (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 self-start px-2 text-[11px]"
                                                disabled={switching !== null}
                                                onClick={() => use(account.id)}
                                            >
                                                {t("planUsage.useHere")}
                                            </Button>
                                        ) : null}
                                    </div>
                                </div>
                            );
                        })
                    )}
                    {failed && accounts !== null ? (
                        <p
                            role="alert"
                            className="border-t border-border/70 px-3.5 py-2 text-[11px] text-muted-foreground"
                        >
                            {t("planUsage.status.stale")}
                        </p>
                    ) : null}
                    {switchError ? (
                        <p
                            role="alert"
                            className="border-t border-border/70 px-3.5 py-2 text-[11px] text-danger"
                        >
                            {switchError}
                        </p>
                    ) : null}
                </div>
                <div className="flex flex-col border-t border-border p-1 text-[13px]">
                    <Link
                        href={settingsSection("providers")}
                        className="rounded-sm px-2.5 py-1.5 hover:bg-muted"
                    >
                        {t("planUsage.manage")}
                    </Link>
                    <Link
                        href={settingsSection("usage")}
                        className="rounded-sm px-2.5 py-1.5 hover:bg-muted"
                    >
                        {t("planUsage.details")}
                    </Link>
                </div>
            </PopoverContent>
        </Popover>
    );
}
