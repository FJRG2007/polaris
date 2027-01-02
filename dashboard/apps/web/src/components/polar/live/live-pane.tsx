"use client";

/**
 * One session of the live view, whole: what it asks, its subagents, task list,
 * background commands and ports, and what can be said or stopped without
 * leaving. Read again whenever the view's stream says something changed.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import type * as shape from "@/lib/polar/live/shape";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { BackgroundTask } from "@/lib/agents/session-background";
import type { PreviewPortsAnswer } from "@/lib/agents/session-preview";
import { CodeSubagents } from "@/components/polar/polar-code-subagents";
import { durationOf, useNow } from "@/components/polar/polar-subagents";
import { CodeAskCard, CodeTodos } from "@/components/polar/polar-code-asks";
import { ExternalLink, RefreshCw, Send, Square, SquareTerminal, X } from "lucide-react";

const CARD = "flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3";
const TOUCH = "[@media(pointer:coarse)]:min-h-11";
/** How often an open command's output is read while the command runs. */
const OUTPUT_MS = 3_000;

export function LivePane({
    sessionId,
    title,
    tick,
    onClose
}: {
    sessionId: string;
    title: string;
    /** Moves when the view learns something changed. */
    tick: number;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [detail, setDetail] = useState<shape.LiveDetail | null>(null);
    const [failed, setFailed] = useState<"load" | "gone" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [text, setText] = useState("");
    const [reading, setReading] = useState<BackgroundTask | null>(null);
    const [again, setAgain] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        readPoll<shape.LiveDetail | null>("/api/polar/live/session", { sessionId }, controller.signal)
            .then((fresh) => {
                setDetail(fresh);
                setFailed(fresh ? null : "gone");
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed("load");
            });
        return () => controller.abort();
    }, [sessionId, tick, again]);

    const act = async (path: string, body: unknown): Promise<boolean> => {
        setBusy(true);
        setError(null);
        const answer = await runAction(
            () => sendAction<{ error?: string }>(path, body),
            setError
        );
        setBusy(false);
        if (answer?.error) setError(answer.error);
        setAgain((n) => n + 1);
        return Boolean(answer && !answer.error);
    };
    const interrupt = () => void act("/api/polar/code/interrupt", { sessionId });
    const send = async () => {
        const message = text.trim();
        if (!message || busy) return;
        if (await act("/api/polar/code/prompt", { sessionId, text: message, attachments: [] }))
            setText("");
    };

    const row = detail?.row;
    const steer = Boolean(detail?.canManage && row?.live);
    return (
        <section
            aria-label={row?.title || title}
            className="flex h-full min-h-0 w-full shrink-0 snap-start flex-col rounded-lg border border-border bg-background lg:w-[26rem]"
        >
            <header className="flex min-w-0 items-center gap-1 border-b border-border p-2">
                <h2
                    className="min-w-0 flex-1 truncate text-sm font-medium"
                    title={row?.title || title}
                >
                    {row?.title || title || t("board.untitled")}
                </h2>
                {steer && row?.state === "working" ? (
                    <ui.Button
                        variant="ghost"
                        size="sm"
                        className={`shrink-0 gap-1 ${TOUCH}`}
                        disabled={busy}
                        onClick={interrupt}
                    >
                        <Square className="size-3" aria-hidden />
                        {t("live.stopTurn")}
                    </ui.Button>
                ) : null}
                <ui.Button asChild variant="ghost" size="icon-sm" className={`shrink-0 ${TOUCH}`}>
                    <Link
                        href={`/polar?session=${encodeURIComponent(sessionId)}`}
                        prefetch={false}
                        aria-label={t("live.openSession")}
                        title={t("live.openSession")}
                    >
                        <ExternalLink className="size-4" />
                    </Link>
                </ui.Button>
                <ui.Button
                    variant="ghost"
                    size="icon-sm"
                    className={`shrink-0 ${TOUCH}`}
                    aria-label={t("live.close")}
                    title={t("live.close")}
                    onClick={onClose}
                >
                    <X className="size-4" />
                </ui.Button>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2">
                {failed ? (
                    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
                        <p className="text-muted-foreground">
                            {t(failed === "gone" ? "live.gone" : "live.loadFailed")}
                        </p>
                        {failed === "load" ? (
                            <ui.Button size="sm" variant="outline" onClick={() => setAgain((n) => n + 1)}>
                                {t("subagents.retry")}
                            </ui.Button>
                        ) : null}
                    </div>
                ) : null}
                {!detail && !failed ? (
                    <div className="flex flex-col gap-2" aria-busy>
                        <ui.Skeleton className="h-16 w-full" />
                        <ui.Skeleton className="h-24 w-full" />
                    </div>
                ) : null}
                {detail && row && failed !== "gone" ? (
                    <>
                        {detail.permission ? (
                            detail.permission.ask ? (
                                <CodeAskCard
                                    key={detail.permission.id}
                                    requestId={detail.permission.id}
                                    ask={detail.permission.ask}
                                    onAnswered={() => setAgain((n) => n + 1)}
                                />
                            ) : (
                                <section aria-label={t("code.permission.title")} className={CARD}>
                                    <p className="text-sm font-medium">
                                        {t("code.permission.asks", { tool: detail.permission.tool })}
                                    </p>
                                    {detail.permission.detail ? (
                                        <p className="max-h-32 overflow-auto overscroll-contain whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
                                            {detail.permission.detail}
                                        </p>
                                    ) : null}
                                    <div className="flex flex-wrap gap-2">
                                        {(["allow", "deny"] as const).map((choice) => (
                                            <ui.Button
                                                key={choice}
                                                size="sm"
                                                variant={choice === "allow" ? "primary" : "outline"}
                                                className={TOUCH}
                                                disabled={busy}
                                                onClick={() =>
                                                    void act("/api/agents/sessions/permission", {
                                                        requestId: detail.permission!.id,
                                                        choice
                                                    })
                                                }
                                            >
                                                {t(`code.permission.${choice}`)}
                                            </ui.Button>
                                        ))}
                                    </div>
                                </section>
                            )
                        ) : null}

                        <CodeSubagents
                            sessionId={sessionId}
                            subagents={detail.subagents}
                            onStop={steer && row.state === "working" ? interrupt : null}
                            stopping={busy}
                        />
                        <CodeTodos todos={detail.todos} />
                        <Background
                            tasks={detail.tasks}
                            onOpen={setReading}
                            onAskStop={
                                steer
                                    ? (task) => setText(t("live.stopRequest", { id: task.id }))
                                    : null
                            }
                        />
                        <Ports sessionId={sessionId} state={row.state} live={row.live} />
                        {missing(detail.support).length > 0 ? (
                            <p className="text-xs text-muted-foreground">
                                {t("live.notReported", {
                                    agent: row.agent,
                                    parts: missing(detail.support)
                                        .map((part) => t(`live.parts.${part}`))
                                        .join(", ")
                                })}
                            </p>
                        ) : null}
                    </>
                ) : null}
            </div>

            {error ? (
                <p role="alert" className="px-2 pb-1 text-xs text-danger-ink">
                    {error}
                </p>
            ) : null}
            {steer ? (
                <form
                    className="flex gap-2 border-t border-border p-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void send();
                    }}
                >
                    <ui.Input
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        maxLength={20_000}
                        aria-label={t("live.message")}
                        placeholder={t("live.message")}
                        className={`min-w-0 flex-1 ${TOUCH}`}
                    />
                    <ui.Button
                        type="submit"
                        size="icon"
                        className={`shrink-0 ${TOUCH}`}
                        aria-label={t("subagents.send")}
                        title={t("subagents.send")}
                        disabled={busy || !text.trim()}
                    >
                        <Send className="size-4" />
                    </ui.Button>
                </form>
            ) : null}
            {reading ? (
                <Output
                    sessionId={sessionId}
                    task={detail?.tasks.find((task) => task.id === reading.id) ?? reading}
                    onClose={() => setReading(null)}
                />
            ) : null}
        </section>
    );
}

/** The parts this agent never reports, so an empty pane says why. */
function missing(support: shape.EngineSupport): ("subagents" | "tasks" | "background")[] {
    return (["subagents", "tasks", "background"] as const).filter((part) => !support[part]);
}

function Background({
    tasks,
    onOpen,
    onAskStop
}: {
    tasks: readonly BackgroundTask[];
    onOpen: (task: BackgroundTask) => void;
    /** Writes the request into the message box: no agent lets one of these be
     *  stopped from outside. */
    onAskStop: ((task: BackgroundTask) => void) | null;
}) {
    const t = useTranslations("polar");
    const now = useNow(tasks.some((task) => task.state === "running"));
    if (tasks.length === 0) return null;
    return (
        <section aria-label={t("live.background")} className={CARD}>
            <h3 className="text-sm font-medium">{t("live.background")}</h3>
            <ul className="flex max-h-56 min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain">
                {tasks.map((task) => {
                    const name = task.command || task.description || task.id;
                    return (
                        <li key={task.id} className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex min-w-0 items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => onOpen(task)}
                                    title={name}
                                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-start hover:bg-card-hover ${TOUCH}`}
                                >
                                    <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                    <span className="min-w-0 truncate font-mono text-xs">{name}</span>
                                </button>
                                {task.state === "running" && onAskStop ? (
                                    <ui.Button
                                        size="sm"
                                        variant="ghost"
                                        className={`shrink-0 ${TOUCH}`}
                                        title={t("live.askStopNote")}
                                        onClick={() => onAskStop(task)}
                                    >
                                        {t("live.askStop")}
                                    </ui.Button>
                                ) : null}
                            </div>
                            <p className="ps-6 text-xs tabular-nums text-muted-foreground">
                                {t(`live.kind.${task.kind}`)} · {t(`live.task.${task.state}`)} ·{" "}
                                {durationOf(t, task.startedAt, task.endedAt, now)}
                            </p>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

function Output({
    sessionId,
    task,
    onClose
}: {
    sessionId: string;
    task: BackgroundTask;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [output, setOutput] = useState<shape.LiveOutput | null>(null);
    const [failed, setFailed] = useState(false);
    const running = task.state === "running";
    const read = useCallback(
        async (signal: AbortSignal) => {
            try {
                const fresh = await readPoll<shape.LiveOutput | null>(
                    "/api/polar/live/output",
                    { sessionId, taskId: task.id },
                    signal
                );
                setOutput(fresh ?? { kind: "unavailable" });
                setFailed(false);
            } catch {
                if (!signal.aborted) setFailed(true);
            }
        },
        [sessionId, task.id]
    );
    // The one open command is the only thing read on a timer.
    useEffect(() => {
        const controller = new AbortController();
        void read(controller.signal);
        const timer = running
            ? setInterval(() => {
                  if (document.visibilityState === "visible") void read(controller.signal);
              }, OUTPUT_MS)
            : null;
        return () => {
            controller.abort();
            if (timer) clearInterval(timer);
        };
    }, [read, running]);
    const name = task.command || task.description || task.id;
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent
                aria-describedby={undefined}
                className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-2xl flex-col gap-3"
            >
                <ui.DialogHeader>
                    <ui.DialogTitle className="min-w-0 truncate pe-6 font-mono text-sm" title={name}>
                        {name}
                    </ui.DialogTitle>
                </ui.DialogHeader>
                <div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-md border border-border p-3">
                    {failed ? (
                        <p role="alert" className="text-sm text-muted-foreground">
                            {t("live.loadFailed")}
                        </p>
                    ) : !output ? (
                        <ui.Skeleton className="h-24 w-full" />
                    ) : output.kind !== "output" ? (
                        <p className="text-sm text-muted-foreground">{t(`live.output.${output.kind}`)}</p>
                    ) : (
                        <>
                            {output.cut ? (
                                <p className="pb-2 text-xs text-muted-foreground">{t("live.output.cut")}</p>
                            ) : null}
                            <pre className="whitespace-pre-wrap break-all font-mono text-xs">
                                {output.text || t("live.output.empty")}
                            </pre>
                        </>
                    )}
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** The web servers the session is running, opened through its preview. Read when
 *  the pane opens, when the session changes state and on request: it asks the
 *  session's machine. */
function Ports({ sessionId, state, live }: { sessionId: string; state: string; live: boolean }) {
    const t = useTranslations("polar");
    const [answer, setAnswer] = useState<PreviewPortsAnswer | null>(null);
    const [again, setAgain] = useState(0);
    useEffect(() => {
        if (!live) return;
        const controller = new AbortController();
        readPoll<PreviewPortsAnswer>("/api/polar/live/ports", { sessionId }, controller.signal)
            .then(setAnswer)
            .catch(() => undefined);
        return () => controller.abort();
    }, [sessionId, state, live, again]);
    if (!live || answer?.kind !== "ports" || answer.open.length + answer.inside.length === 0)
        return null;
    return (
        <section aria-label={t("code.preview.ports")} className={CARD}>
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{t("code.preview.ports")}</h3>
                <ui.Button
                    size="icon-sm"
                    variant="ghost"
                    className={TOUCH}
                    aria-label={t("live.refresh")}
                    title={t("live.refresh")}
                    onClick={() => setAgain((n) => n + 1)}
                >
                    <RefreshCw className="size-4" />
                </ui.Button>
            </div>
            <ul className="flex flex-wrap gap-2">
                {answer.open.map((port) => (
                    <li key={port}>
                        <ui.Button asChild size="sm" variant="outline" className={`gap-1 ${TOUCH}`}>
                            <a href={`${answer.base}/${port}/`} target="_blank" rel="noreferrer">
                                {t("live.open", { port })}
                                <ExternalLink className="size-3" aria-hidden />
                            </a>
                        </ui.Button>
                    </li>
                ))}
            </ul>
            {answer.inside.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                    {t("code.preview.inside", { ports: answer.inside.join(", ") })}
                </p>
            ) : null}
        </section>
    );
}
