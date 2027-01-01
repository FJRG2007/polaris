"use client";

/**
 * How a tab or a session row says what is happening in it: one mark, in a
 * 12px box, the same everywhere. Color means a state and nothing else does.
 */

import { cn } from "@polaris/ui";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarRunView } from "@/lib/polar/runs";
import { MessageCircleQuestion } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export type TabState = "working" | "asking" | "failed" | "unread" | "done" | "off";

/** What a Code session's state is drawn as. */
export function sessionTabState(state: PolarCodeRow["state"], unread: boolean): TabState {
    if (state === "queued" || state === "starting" || state === "working") return "working";
    if (state === "waiting") return "asking";
    if (state === "failed") return "failed";
    if (unread) return "unread";
    return state === "idle" ? "done" : "off";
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
    done: 4,
    off: 5
};

export function StateMark({ state, className }: { state: TabState; className?: string }) {
    const t = useTranslations("polar");
    const label = t(`bench.state.${state}`);
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            data-state={state}
            className={cn("flex size-3 shrink-0 items-center justify-center", className)}
        >
            {state === "working" ? (
                <span className="size-2 rounded-full border-[1.5px] border-warning-edge border-t-warning motion-safe:animate-spin motion-reduce:border-warning" />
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
