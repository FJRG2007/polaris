"use client";

/**
 * What a running session is doing, under its row in the sidebar: the step it
 * is on, how far its plan is, and its subagents one line each. All the running
 * sessions are asked about together, and only while the page is in view.
 */

import { cn } from "@polaris/ui";
import { readPoll } from "@/lib/poll-fetch";
import { ChevronRight } from "lucide-react";
import { toolLine } from "@/lib/polar/step-words";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SessionActivity } from "@/lib/polar/code-activity-shape";
import { durationOf, StatusMark, useNow } from "@/components/polar/polar-subagents";

const POLL_MS = 4000;
/** The most ids the route takes at once (`ACTIVITY_MOST`). */
const ASKED = 30;

/** `ids`: the sessions that are working or waiting. */
export function useSessionsActivity(ids: readonly string[]): ReadonlyMap<string, SessionActivity> {
    const [found, setFound] = useState<ReadonlyMap<string, SessionActivity>>(new Map());
    const asked = ids.slice(0, ASKED).join(",");
    useEffect(() => {
        if (!asked) {
            setFound((now) => (now.size === 0 ? now : new Map()));
            return;
        }
        const controller = new AbortController();
        let busy = false;
        const read = () => {
            if (busy || document.visibilityState !== "visible") return;
            busy = true;
            readPoll<SessionActivity[]>(
                "/api/polar/code/activity",
                { ids: asked },
                controller.signal
            )
                .then((list) => setFound(new Map(list.map((each) => [each.id, each]))))
                // What was last known stays, and the next read is moments away.
                .catch(() => undefined)
                .finally(() => {
                    busy = false;
                });
        };
        read();
        const timer = setInterval(read, POLL_MS);
        document.addEventListener("visibilitychange", read);
        return () => {
            controller.abort();
            clearInterval(timer);
            document.removeEventListener("visibilitychange", read);
        };
    }, [asked]);
    return found;
}

export function SessionActivityLines({ activity }: { activity: SessionActivity }) {
    const t = useTranslations("polar");
    const { step, plan, subagents, running } = activity;
    // Opens itself when subagents start, and stays as the person left it after.
    const [picked, setPicked] = useState<boolean | null>(null);
    const open = picked ?? running > 0;
    const had = useRef(running > 0);
    useEffect(() => {
        if (had.current && running === 0) setPicked(null);
        had.current = running > 0;
    }, [running]);
    const now = useNow(open && running > 0);
    const line =
        plan?.now ??
        (step ? toolLine(t, step.tool, step.running ? "running" : "done", step.input) : null);
    if (!line && !plan && subagents.length === 0) return null;
    return (
        <>
            <div className="flex h-4 min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={line ?? undefined}>
                    {line}
                </span>
                {plan ? (
                    <span
                        className="shrink-0 tabular-nums"
                        title={t("code.todos.done", { done: plan.done, total: plan.total })}
                    >
                        {plan.done}/{plan.total}
                    </span>
                ) : null}
                {subagents.length > 0 ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-label={t(open ? "code.subagents.hide" : "code.subagents.show")}
                        title={t(open ? "code.subagents.hide" : "code.subagents.show")}
                        onClick={() => setPicked(!open)}
                        className="relative z-[1] -me-1 inline-flex h-5 shrink-0 items-center gap-0.5 rounded px-1 tabular-nums hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:justify-center"
                    >
                        {running || subagents.length}
                        <ChevronRight
                            aria-hidden
                            className={cn("size-3 transition-transform", open && "rotate-90")}
                        />
                    </button>
                ) : null}
            </div>
            {open && subagents.length > 0 ? (
                <ul
                    aria-label={t("subagents.title")}
                    className="ms-1.5 flex flex-col gap-0.5 border-s border-border ps-2"
                >
                    {subagents.map((each) => {
                        const name = each.description || each.type || t("code.subagents.untitled");
                        const doing =
                            each.status === "running" && each.tool
                                ? toolLine(t, each.tool, "running")
                                : null;
                        return (
                            <li
                                key={each.id}
                                title={[name, each.type, doing].filter(Boolean).join("\n")}
                                className="relative z-[1] flex h-5 min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground"
                            >
                                <StatusMark status={each.status} />
                                <span className="sr-only">
                                    {t(`subagents.status.${each.status}`)}
                                </span>
                                <span
                                    className={cn(
                                        "min-w-0 flex-1 truncate",
                                        each.status === "running" && "text-foreground"
                                    )}
                                >
                                    {name}
                                    {doing ? (
                                        <span className="text-muted-foreground">{` - ${doing}`}</span>
                                    ) : null}
                                </span>
                                {each.startedAt === null ? null : (
                                    <span className="shrink-0 tabular-nums">
                                        {durationOf(t, each.startedAt, each.endedAt, now)}
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </>
    );
}
