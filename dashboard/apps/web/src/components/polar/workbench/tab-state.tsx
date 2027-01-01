"use client";

/**
 * How a tab or a session row says what is happening in it: one mark, in a
 * 12px box, the same everywhere. Color means a state and nothing else does.
 */

import { cn } from "@polaris/ui";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarRunView } from "@/lib/polar/runs";
import { CirclePause, Clock, Eye, MessageCircleQuestion, Moon } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export type TabState =
    | "working"
    | "queued"
    | "asking"
    | "failed"
    | "interrupted"
    | "unread"
    | "monitoring"
    | "done"
    | "asleep"
    | "off";

/** What a Code session's state is drawn as. */
export function sessionTabState(
    row: Pick<PolarCodeRow, "state" | "asleep" | "turnFailed" | "watching" | "interrupted">,
    unread: boolean
): TabState {
    const { state, asleep } = row;
    // A machine asleep is doing nothing, whatever it was doing last.
    if (asleep && state !== "failed" && state !== "stopped") return unread ? "unread" : "asleep";
    if (state === "queued") return "queued";
    if (state === "starting" || state === "working") return "working";
    if (state === "waiting") return "asking";
    if (state === "failed" || (row.turnFailed && state !== "stopped")) return "failed";
    if (unread) return "unread";
    if (state !== "idle") return "off";
    if (row.interrupted) return "interrupted";
    return row.watching ? "monitoring" : "done";
}

/** What a chat's answer is drawn as; null for a chat with nothing going on. */
export function chatTabState(run: PolarRunView | undefined): TabState | null {
    if (!run) return null;
    if (run.state === "running") return "working";
    if (run.state === "approval") return "asking";
    if (run.state === "failed") return "failed";
    return run.unread ? "unread" : null;
}

/** The order states are listed in when what needs a person goes first. */
export const STATE_RANK: Record<TabState, number> = {
    asking: 0,
    failed: 1,
    unread: 2,
    working: 3,
    queued: 4,
    interrupted: 5,
    monitoring: 6,
    done: 7,
    asleep: 8,
    off: 9
};

/** The turn's plan as a fraction, when the agent keeps one. */
export interface TurnPlan {
    readonly done: number;
    readonly total: number;
}

export function StateMark({
    state,
    plan,
    className
}: {
    state: TabState;
    plan?: TurnPlan | null;
    className?: string;
}) {
    const t = useTranslations("polar");
    const ring = state === "working" && plan && plan.total > 0 ? plan : null;
    const label = ring
        ? t("bench.state.progress", { done: ring.done, total: ring.total })
        : t(`bench.state.${state}`);
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            data-state={state}
            className={cn("flex size-3 shrink-0 items-center justify-center", className)}
        >
            {ring ? (
                <svg viewBox="0 0 12 12" className="size-3 -rotate-90" aria-hidden>
                    <circle cx="6" cy="6" r="4.5" fill="none" strokeWidth="2" className="stroke-warning-edge" />
                    <circle
                        cx="6"
                        cy="6"
                        r="4.5"
                        fill="none"
                        strokeWidth="2"
                        pathLength="100"
                        // A sliver at nothing done, so the ring is seen to be one.
                        strokeDasharray={`${Math.max(8, (ring.done / ring.total) * 100)} 100`}
                        className="stroke-warning"
                    />
                </svg>
            ) : state === "working" ? (
                <span className="size-2 rounded-full border-[1.5px] border-warning-edge border-t-warning motion-safe:animate-spin motion-reduce:border-warning" />
            ) : state === "queued" ? (
                <Clock className="size-3 text-muted-foreground" aria-hidden />
            ) : state === "asleep" ? (
                <Moon className="size-3 text-muted-foreground" aria-hidden />
            ) : state === "interrupted" ? (
                <CirclePause className="size-3 text-muted-foreground" aria-hidden />
            ) : state === "monitoring" ? (
                <Eye className="size-3 text-muted-foreground" aria-hidden />
            ) : state === "asking" ? (
                <MessageCircleQuestion className="size-3 text-warning-ink" aria-hidden />
            ) : (
                <span
                    className={cn(
                        "rounded-full",
                        state === "failed"
                            ? "size-1.5 bg-danger"
                            : state === "unread"
                              ? "size-2 bg-primary"
                              : state === "done"
                                ? "size-2 bg-success"
                                : "size-2 bg-muted-foreground/40"
                    )}
                />
            )}
        </span>
    );
}
