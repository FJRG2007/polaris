"use client";

/**
 * How full a Polar chat's context is, and the divider a compaction leaves in
 * the conversation. The figures come from `lib/polar/compaction.ts`: the
 * provider's own count of the last turn, the draft estimated, against the
 * model's window when one is known.
 */

import { useDisplayFormat } from "@/components/display-format";
import { useEffect, useId, useState } from "react";
import { ChevronDown, Minimize2 } from "lucide-react";
import {
    cn,
    Button,
    Dialog,
    DialogTitle,
    DialogHeader,
    DialogContent,
    DialogDescription,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Skeleton
} from "@polaris/ui";
import type { ThreadUsage } from "@/lib/polar/usage";
import { formatTokens, formatUsd } from "@/lib/polar/usage-format";
import { usePolarDisplay } from "@/components/polar/polar-display";
import { contextFill, type ContextLevel } from "@/lib/polar/compaction";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

const LEVEL_BAR: Record<ContextLevel, string> = {
    ok: "bg-primary",
    warn: "bg-warning",
    over: "bg-danger"
};

const LEVEL_RING: Record<ContextLevel, string> = {
    ok: "text-primary",
    warn: "text-warning",
    over: "text-danger"
};

/** The line a compaction leaves: earlier messages above stay readable, the
 *  summary that replaced them for the model opens below. */
export function CompactionDivider({ summary, auto }: { summary: string; auto: boolean }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const panel = useId();
    return (
        <div className="flex flex-col gap-2 py-1">
            <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={panel}
                    onClick={() => setOpen(!open)}
                    className="inline-flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-card-hover hover:text-foreground"
                >
                    <Minimize2 className="size-3.5 shrink-0" />
                    <span className="truncate">
                        {t(auto ? "compact.dividerAuto" : "compact.divider")}
                    </span>
                    <ChevronDown
                        className={cn(
                            "size-3.5 shrink-0 transition-transform",
                            open && "rotate-180"
                        )}
                    />
                </button>
                <span className="h-px flex-1 bg-border" />
            </div>
            {open ? (
                <div
                    id={panel}
                    className="whitespace-pre-wrap break-words rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
                >
                    {summary}
                </div>
            ) : null}
        </div>
    );
}

/** What the whole chat has spent so far, from the saved answers. A chat that
 *  was never saved (temporary, or not sent yet) has spent nothing. */
export function ChatSpend({ threadId }: { threadId: string | null }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    const locale = useLocale();
    const [state, setState] = useState<ThreadUsage | "empty" | "failed" | null>(
        threadId ? null : "empty"
    );
    useEffect(() => {
        if (!threadId) return setState("empty");
        let live = true;
        void fetch(`/api/polar/threads/${threadId}/usage`)
            .then(async (response) => {
                if (response.status === 404) return "empty" as const;
                return response.ok ? ((await response.json()) as ThreadUsage) : ("failed" as const);
            })
            .catch(() => "failed" as const)
            .then((next) => (live ? setState(next) : undefined));
        return () => {
            live = false;
        };
    }, [threadId]);
    const usage = typeof state === "object" && state && state.answers > 0 ? state : null;
    return (
        <section className="flex flex-col gap-1">
            <h3 className="text-sm font-medium text-foreground">{t("contextUsage.chat")}</h3>
            {state === null ? (
                <Skeleton className="h-5 w-48" />
            ) : state === "failed" ? (
                <p className="text-sm text-muted-foreground">{t("contextUsage.chatFailed")}</p>
            ) : usage ? (
                <p className="text-sm tabular-nums text-muted-foreground" data-polar-chat-spend>
                    {t("contextUsage.chatTotal", {
                        tokens: formatTokens(
                            usage.inputTokens + usage.outputTokens,
                            locale,
                            numberLocale
                        ),
                        answers: usage.answers
                    })}
                    {usage.answers > usage.unpriced
                        ? ` - ${t("usage.cost", { cost: formatUsd(usage.costUsd, numberLocale) })}`
                        : null}
                </p>
            ) : (
                <p className="text-sm text-muted-foreground">{t("contextUsage.chatEmpty")}</p>
            )}
        </section>
    );
}

/** The bar and the words for how full the context is. */
function ContextMeter({ fill }: { fill: { share: number; level: ContextLevel } }) {
    const t = useTranslations("polar");
    return (
        <div className="flex flex-col gap-1.5">
            <div
                role="meter"
                aria-label={t("contextUsage.title")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.round(fill.share * 100))}
                className="h-2 w-full overflow-hidden rounded-full bg-muted"
            >
                <div
                    className={cn("h-full rounded-full", LEVEL_BAR[fill.level])}
                    style={{ width: `${Math.min(100, fill.share * 100)}%` }}
                />
            </div>
            <p className="text-xs text-muted-foreground">
                {t(`contextUsage.levels.${fill.level}`)}
            </p>
        </div>
    );
}

/** "12k of 200k tokens (6%)", or the count alone when the window is not known. */
function useContextWords(): (used: number, window: number | null) => string {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    const locale = useLocale();
    return (used, window) => {
        const fill = contextFill(used, window);
        return fill && window
            ? t("contextUsage.used", {
                  used: formatTokens(used, locale, numberLocale),
                  window: formatTokens(window, locale, numberLocale),
                  share: Math.round(fill.share * 100)
              })
            : t("contextUsage.unknown", { used: formatTokens(used, locale, numberLocale) });
    };
}

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** The share of the window below which the ring is not drawn. */
const RING_FROM = 0.5;

/**
 * A ring in the composer that fills as the chat uses the model's window, and
 * opens to the figures: tokens against the limit, what the chat has cost,
 * Compact, and the month's usage. Drawn from half of a known window on.
 */
export function ContextRing({
    used,
    draft,
    window,
    threadId,
    canCompact,
    onCompact,
    onMonth
}: {
    used: number;
    draft: number;
    window: number | null;
    /** The chat whose spend is shown; null when it is not saved. */
    threadId: string | null;
    canCompact: boolean;
    onCompact: () => void;
    onMonth: () => void;
}) {
    const t = useTranslations("polar");
    const words = useContextWords();
    const [open, setOpen] = useState(false);
    const total = used + draft;
    const fill = contextFill(total, window);
    // Quiet until the room is worth watching: half of the window gone.
    if (!fill || fill.share < RING_FROM) return null;
    const share = Math.min(1, fill.share);
    const label = `${t("contextUsage.title")}: ${words(total, window)}`;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    title={label}
                    data-polar-context-ring
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
                >
                    <svg viewBox="0 0 18 18" className="size-[18px] -rotate-90" aria-hidden>
                        <circle
                            cx="9"
                            cy="9"
                            r={RING_RADIUS}
                            fill="none"
                            strokeWidth="2.5"
                            className="stroke-muted"
                        />
                        <circle
                            cx="9"
                            cy="9"
                            r={RING_RADIUS}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeDasharray={RING_LENGTH}
                            strokeDashoffset={RING_LENGTH * (1 - share)}
                            className={LEVEL_RING[fill.level]}
                        />
                    </svg>
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="end"
                side="top"
                className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-4"
            >
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-sm font-medium text-foreground">
                        {t("contextUsage.title")}
                    </h3>
                    <p className="break-words text-sm tabular-nums text-muted-foreground">
                        {words(total, window)}
                    </p>
                </div>
                <ContextMeter fill={fill} />
                <ChatSpend threadId={threadId} />
                <div className="flex flex-wrap justify-end gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            setOpen(false);
                            onMonth();
                        }}
                    >
                        {t("contextUsage.month")}
                    </Button>
                    <Button
                        size="sm"
                        disabled={!canCompact}
                        onClick={() => {
                            setOpen(false);
                            onCompact();
                        }}
                    >
                        <Minimize2 />
                        {t("compact.now")}
                    </Button>
                </div>
            </PopoverContent>
        </Popover>
    );
}

/** How full the context is, as numbers and a bar, with Compact at hand. */
export function ContextDialog({
    used,
    window,
    threadId,
    canCompact,
    onCompact,
    onMonth,
    onClose,
    children
}: {
    used: number;
    window: number | null;
    /** The chat whose spend is shown; null when it is not saved. */
    threadId: string | null;
    canCompact: boolean;
    onCompact: () => void;
    onMonth: () => void;
    onClose: () => void;
    children?: React.ReactNode;
}) {
    const t = useTranslations("polar");
    const words = useContextWords();
    const fill = contextFill(used, window);
    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="flex max-w-md flex-col gap-4">
                <DialogHeader>
                    <DialogTitle>{t("contextUsage.title")}</DialogTitle>
                    <DialogDescription>{words(used, window)}</DialogDescription>
                </DialogHeader>
                {fill ? <ContextMeter fill={fill} /> : null}
                <ChatSpend threadId={threadId} />
                {children}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={onMonth}>
                        {t("contextUsage.month")}
                    </Button>
                    <Button size="sm" disabled={!canCompact} onClick={onCompact}>
                        <Minimize2 />
                        {t("compact.now")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The bar above the composer: the conversation as the provider last counted
 * it plus the draft, against the model's window. It warns as the chat nears
 * the window, and once the chat no longer fits - after a switch to a model
 * with a smaller window, say - it says so and offers Compact. Nothing when the
 * window is not known, or the person turned the bar off.
 */
export function ContextBar({
    used,
    draft,
    window,
    canCompact,
    onCompact
}: {
    used: number;
    draft: number;
    window: number | null;
    canCompact: boolean;
    /** Null where the conversation is compacted by somebody else (a coding
     *  agent does its own): the bar warns, and offers nothing to press. */
    onCompact: (() => void) | null;
}) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("polar");
    const locale = useLocale();
    const display = usePolarDisplay();
    const fill = contextFill(used + draft, window);
    // Only once it is nearly full; below that the ring keeps the detail.
    if (!display.showContextBar || !fill || !window || fill.level === "ok") return null;
    const share = Math.round(fill.share * 100);
    const detail = t("contextBar.detail", {
        used: formatTokens(used + draft, locale, numberLocale),
        window: formatTokens(window, locale, numberLocale),
        share,
        draft: formatTokens(draft, locale, numberLocale)
    });
    return (
        <div className="flex flex-col gap-1 pb-2" data-polar-context-bar>
            <div className="flex min-w-0 items-center gap-2" title={detail}>
                <div
                    role="meter"
                    aria-label={t("contextBar.label")}
                    aria-valuetext={detail}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.min(100, share)}
                    className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
                >
                    <div
                        className={cn("h-full rounded-full", LEVEL_BAR[fill.level])}
                        style={{ width: `${Math.min(100, fill.share * 100)}%` }}
                    />
                </div>
                <span
                    className="min-w-0 max-w-full shrink-0 truncate text-xs tabular-nums text-foreground-subtle"
                    title={t("contextBar.short", { share })}
                >
                    {t("contextBar.short", { share })}
                </span>
            </div>
            {fill.level === "over" ? (
                <div
                    role="status"
                    className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-danger-ink"
                >
                    <span className="min-w-0 flex-[1_1_16rem]">{t("contextBar.over")}</span>
                    {onCompact ? (
                        <Button
                            className="ms-auto"
                            size="xs"
                            variant="outline"
                            disabled={!canCompact}
                            onClick={onCompact}
                        >
                            <Minimize2 />
                            {t("compact.now")}
                        </Button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
