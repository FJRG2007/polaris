"use client";

/**
 * One always-on agent: who it is and what it is doing, what waits for an
 * answer, what it did, what it remembers and how it is set up.
 */

import { HeldCall } from "./held-call";
import * as ui from "@polaris/ui";
import { AgentAvatar } from "./avatar";
import { STATE_DOT } from "./bench-agents";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { errorKey } from "./new-agent-dialog";
import { GiveTaskDialog } from "./give-task-dialog";
import { AgentSettings } from "./agent-settings";
import { AgentChats } from "./agent-chats";
import { ImportNotesButton } from "./import-notes-button";
import { RelativeTime } from "@/components/relative-time";
import { usePolarPane } from "@/components/polar/workbench/pane";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ALWAYS_ON_URL, announceChange, request, useLive } from "./api";
import { NOTE_BODY_MAX, NOTE_NAME_MAX } from "@/lib/polar/always-on/shared";
import type { AgentDetail, NoteView, RunView } from "@/lib/polar/always-on/shared";
import { Ellipsis, ListChecks, Pause, Pencil, Play, RotateCcw, Trash2, Zap } from "lucide-react";

export type Send = (body: Record<string, unknown>) => Promise<boolean>;

const TABS = ["activity", "chats", "memory", "settings"] as const;
type Tab = (typeof TABS)[number];

export function AgentPage({ agentId }: { agentId: string }) {
    const t = useTranslations("polar");
    const pane = usePolarPane();
    const url = `${ALWAYS_ON_URL}/${encodeURIComponent(agentId)}`;
    const {
        data: agent,
        error,
        reload
    } = useLive<AgentDetail>(url, (now) =>
        now.runs.some((run) => run.status === "running" || run.status === "queued")
    );
    const [tab, setTab] = useState<Tab>("activity");
    // Drawn on the first look and then kept, so what is typed in it stays; with
    // nothing typed, each look starts from how the agent is now.
    const [settings, setSettings] = useState(0);
    const typed = useRef(false);
    const show = (next: Tab) => {
        setTab(next);
        if (next === "settings" && !typed.current) setSettings((turn) => turn + 1);
    };
    const [problem, setProblem] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<"reset" | "delete" | null>(null);
    const [giving, setGiving] = useState(false);

    const act = async (method: "POST" | "PATCH" | "DELETE", body?: unknown) => {
        const result = await request(url, method, body);
        setProblem(result.error);
        if (method !== "DELETE") await reload();
        announceChange();
        return !result.error;
    };
    const send: Send = (body) => act("POST", body);
    const unread = agent?.unread ?? false;
    useEffect(() => {
        if (unread) void request(url, "POST", { action: "seen" }).then(announceChange);
    }, [unread, url]);

    if (!agent) {
        return error ? (
            <ui.EmptyState
                title={t(error === "not_found" ? "alwaysOn.gone" : "alwaysOn.loadFailed")}
                action={
                    <ui.Button variant="outline" onClick={() => void reload()}>
                        {t("alwaysOn.retry")}
                    </ui.Button>
                }
            />
        ) : (
            <div className="mx-auto w-full max-w-3xl space-y-4 p-4">
                <div className="flex items-center gap-3">
                    <ui.Skeleton className="size-10" />
                    <ui.Skeleton className="h-6 w-48" />
                </div>
                <ui.Skeleton className="h-24 w-full" />
                <ui.Skeleton className="h-40 w-full" />
            </div>
        );
    }
    const owner = agent.access === "owner";
    const tabs = TABS.filter((each) => each !== "settings" || agent.access !== "chat");
    return (
        <div className="h-full min-h-0 overflow-y-auto overscroll-contain">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-3 sm:p-5">
                <header className="flex flex-wrap items-start gap-3">
                    <AgentAvatar
                        avatar={agent.avatar}
                        engine={agent.engine}
                        className="size-11 rounded-lg"
                    />
                    <div className="min-w-0 flex-1 basis-48">
                        <h1 className="truncate text-lg font-semibold" title={agent.name}>
                            {agent.name}
                        </h1>
                        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                            <span
                                className={ui.cn("size-2 rounded-full", STATE_DOT[agent.state])}
                                aria-hidden
                            />
                            <span>{t(`alwaysOn.state.${agent.state}`)}</span>
                            {agent.description ? (
                                <span className="min-w-0 break-words">{agent.description}</span>
                            ) : null}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <ui.Button
                            size="sm"
                            disabled={owner && agent.paused}
                            onClick={() => void send({ action: "ask", message: "" })}
                        >
                            <Zap className="size-3.5" />
                            {t("alwaysOn.runNow")}
                        </ui.Button>
                        {agent.engine === "polar" ? (
                            <ui.Button
                                size="sm"
                                variant="outline"
                                disabled={owner && agent.paused}
                                onClick={() => setGiving(true)}
                            >
                                <ListChecks className="size-3.5" />
                                {t("alwaysOn.give.open")}
                            </ui.Button>
                        ) : null}
                        {owner ? (
                            <ui.Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                    void send({ action: agent.paused ? "resume" : "pause" })
                                }
                            >
                                {agent.paused ? (
                                    <Play className="size-3.5" />
                                ) : (
                                    <Pause className="size-3.5" />
                                )}
                                {t(agent.paused ? "alwaysOn.resume" : "alwaysOn.pause")}
                            </ui.Button>
                        ) : null}
                        <ui.DropdownMenu>
                            <ui.DropdownMenuTrigger asChild>
                                <ui.Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("alwaysOn.more")}
                                >
                                    <Ellipsis className="size-4" />
                                </ui.Button>
                            </ui.DropdownMenuTrigger>
                            <ui.DropdownMenuContent align="end">
                                <ui.DropdownMenuItem onSelect={() => setConfirm("reset")}>
                                    <RotateCcw className="size-3.5" />
                                    {t("alwaysOn.reset")}
                                </ui.DropdownMenuItem>
                                {owner ? (
                                    <ui.DropdownMenuItem
                                        onSelect={() => setConfirm("delete")}
                                        className="text-danger"
                                    >
                                        <Trash2 className="size-3.5" />
                                        {t("alwaysOn.delete")}
                                    </ui.DropdownMenuItem>
                                ) : null}
                            </ui.DropdownMenuContent>
                        </ui.DropdownMenu>
                    </div>
                </header>

                {agent.paused && agent.pausedReason && agent.pausedReason !== "person" ? (
                    <p
                        role="status"
                        className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-sm"
                    >
                        {t(
                            agent.pausedReason === "edited"
                                ? "alwaysOn.stoppedEdited"
                                : "alwaysOn.stoppedFailures"
                        )}
                    </p>
                ) : null}
                {agent.limit ? (
                    <p
                        role="status"
                        className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-sm"
                    >
                        {t(
                            agent.limit.reason === "spend"
                                ? "alwaysOn.limitedSpend"
                                : "alwaysOn.limitedRuns"
                        )}{" "}
                        <RelativeTime iso={agent.limit.resumesAt} tense="future" />
                    </p>
                ) : null}
                {problem ? (
                    <p role="alert" className="text-sm text-danger">
                        {t(`alwaysOn.errors.${errorKey(problem)}`)}
                    </p>
                ) : null}

                <ui.SegmentedControl
                    value={tab}
                    onValueChange={(value: string) => show(value as Tab)}
                    options={tabs.map((each) => ({
                        value: each,
                        label: t(`alwaysOn.tabs.${each}`)
                    }))}
                    aria-label={t("alwaysOn.title")}
                />

                <div hidden={tab !== "activity"}>
                    <Activity agent={agent} send={send} />
                </div>
                {tab === "chats" ? <AgentChats agentId={agentId} name={agent.name} /> : null}
                {tab === "memory" ? <Memory notes={agent.notes} send={send} /> : null}
                {settings > 0 && agent.access !== "chat" ? (
                    <div hidden={tab !== "settings"}>
                        <AgentSettings
                            key={settings}
                            agent={agent}
                            send={send}
                            save={(patch) => act("PATCH", patch)}
                            typed={typed}
                        />
                    </div>
                ) : null}
            </div>
            <GiveTaskDialog agentId={agentId} open={giving} onOpenChange={setGiving} />
            <ui.ConfirmDeleteDialog
                open={confirm !== null}
                onOpenChange={(open: boolean) => !open && setConfirm(null)}
                title={t(confirm === "delete" ? "alwaysOn.deleteTitle" : "alwaysOn.resetTitle", {
                    agent: agent.name
                })}
                name={agent.name}
                kind="agent"
                requireTyping={false}
                description={t(confirm === "delete" ? "alwaysOn.deleteBody" : "alwaysOn.resetBody")}
                confirmLabel={t(confirm === "delete" ? "alwaysOn.delete" : "alwaysOn.reset")}
                onConfirm={async () => {
                    const which = confirm;
                    setConfirm(null);
                    if (which === "delete") {
                        if (await act("DELETE")) pane?.gone();
                    } else await send({ action: "reset" });
                }}
            />
        </div>
    );
}

const ACTIVITY_FILTERS = ["all", "unread", "done", "failed", "skipped"] as const;

function Activity({ agent, send }: { agent: AgentDetail; send: Send }) {
    const t = useTranslations("polar");
    const pane = usePolarPane();
    const [message, setMessage] = useState("");
    const [sending, setSending] = useState(false);
    const now = agent.runs.filter((run) => run.status === "running" || run.status === "queued");
    const [shown, setShown] = useState<(typeof ACTIVITY_FILTERS)[number]>("all");
    const past = agent.runs.filter((run) => run.status !== "running" && run.status !== "queued");
    const filtered = past.filter(
        (run) => shown === "all" || (shown === "unread" ? run.unread : run.status === shown)
    );
    const submit = async () => {
        if (!message.trim() || sending) return;
        setSending(true);
        if (await send({ action: "ask", message })) setMessage("");
        setSending(false);
    };
    const open = (run: RunView) => {
        if (run.sessionId)
            pane?.open({ kind: "session", sessionId: run.sessionId }, { title: agent.name });
        else if (run.threadId)
            pane?.open({ kind: "chat", threadId: run.threadId }, { title: agent.name });
    };
    const row = (run: RunView) => {
        const linked = Boolean(run.sessionId || run.threadId);
        const words = run.status === "failed" ? failure(run.error, t) : run.summary || run.input;
        return (
            <li key={run.id}>
                <button
                    type="button"
                    disabled={!linked}
                    onClick={() => open(run)}
                    className="flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-2 text-start enabled:hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    <span
                        aria-hidden
                        className={ui.cn(
                            "mt-1.5 size-2 shrink-0 rounded-full",
                            run.status === "done" && "bg-success",
                            run.status === "failed" && "bg-danger",
                            run.status === "running" && "animate-pulse bg-primary",
                            (run.status === "queued" || run.status === "skipped") &&
                                "bg-muted-foreground/50"
                        )}
                    />
                    <span className="min-w-0 flex-1">
                        <span
                            className={ui.cn(
                                "flex flex-wrap items-baseline gap-x-2 text-sm",
                                run.unread && "font-semibold"
                            )}
                        >
                            {t(`alwaysOn.trigger.${run.trigger as "manual"}`)}
                            <span className="text-xs font-normal text-muted-foreground">
                                {t(`alwaysOn.run.${run.status as "done"}`)}
                            </span>
                        </span>
                        {words ? (
                            <span className="line-clamp-2 break-words text-xs text-muted-foreground">
                                {words}
                            </span>
                        ) : null}
                    </span>
                    <RelativeTime
                        iso={run.createdAt}
                        className="shrink-0 text-xs text-muted-foreground"
                    />
                </button>
                {run.taskId ? (
                    <Link
                        href={`/tasks/t/${run.taskId}`}
                        className="ms-6 inline-flex min-h-6 items-center rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-9"
                    >
                        {t("alwaysOn.give.openTask")}
                    </Link>
                ) : null}
            </li>
        );
    };
    return (
        <div className="flex flex-col gap-4">
            <form
                className="flex items-end gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                }}
            >
                <ui.Textarea
                    rows={2}
                    value={message}
                    aria-label={t("alwaysOn.message", { agent: agent.name })}
                    placeholder={t("alwaysOn.message", { agent: agent.name })}
                    onChange={(event) => setMessage(event.target.value)}
                    onKeyDown={(event) => {
                        if (
                            event.key === "Enter" &&
                            !event.shiftKey &&
                            !event.nativeEvent.isComposing
                        ) {
                            event.preventDefault();
                            void submit();
                        }
                    }}
                    className="min-w-0 flex-1"
                />
                <ui.Button type="submit" disabled={!message.trim() || sending}>
                    {t("alwaysOn.send")}
                </ui.Button>
            </form>

            {agent.approvals.length > 0 ? (
                <section aria-label={t("alwaysOn.approvals")} className="flex flex-col gap-2">
                    <h2 className="text-sm font-semibold">{t("alwaysOn.approvals")}</h2>
                    {agent.approvals.map((approval) => (
                        <HeldCall
                            key={approval.id}
                            approval={approval}
                            onAnswer={(approve) =>
                                void send({ action: "answer", approvalId: approval.id, approve })
                            }
                        />
                    ))}
                </section>
            ) : null}

            {now.length > 0 ? (
                <section
                    aria-label={t("alwaysOn.now")}
                    className="rounded-lg border border-primary/40 p-1"
                >
                    <h2 className="px-2 pt-1 text-sm font-semibold">{t("alwaysOn.now")}</h2>
                    <ul>{now.map(row)}</ul>
                </section>
            ) : null}

            <section aria-label={t("alwaysOn.history")}>
                <h2 className="mb-1 text-sm font-semibold">{t("alwaysOn.history")}</h2>
                {past.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("alwaysOn.noHistory")}</p>
                ) : (
                    <>
                    <div role="group" aria-label={t("alwaysOn.filter.label")} className="flex flex-wrap gap-1.5">
                        {ACTIVITY_FILTERS.map((filter) => (
                            <ui.Button
                                key={filter}
                                type="button"
                                size="sm"
                                variant={shown === filter ? "secondary" : "ghost"}
                                aria-pressed={shown === filter}
                                onClick={() => setShown(filter)}
                            >
                                {t(`alwaysOn.filter.${filter}`)}
                            </ui.Button>
                        ))}
                    </div>
                    {filtered.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("alwaysOn.filter.none")}</p>
                    ) : null}
                    <ul className="divide-y divide-border">{filtered.map(row)}</ul>
                    </>
                )}
                {agent.nextRunAt && !agent.paused ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                        {t("alwaysOn.next")} <RelativeTime iso={agent.nextRunAt} tense="future" />
                    </p>
                ) : null}
            </section>
        </div>
    );
}

const FAILURES = [
    "no_access",
    "no_code",
    "no_model",
    "limit",
    "no_repo",
    "interrupted",
    "session",
    "unfinished",
    "timeout"
] as const;

/** Why a run failed, in words; a session's own sentence is shown as it is. */
function failure(error: string | null, t: ReturnType<typeof useTranslations<"polar">>): string {
    if ((FAILURES as readonly string[]).includes(error ?? ""))
        return t(`alwaysOn.failures.${error as (typeof FAILURES)[number]}`);
    return error && error.includes(" ") ? error : t("alwaysOn.failures.failed");
}

function Memory({ notes, send }: { notes: NoteView[]; send: Send }) {
    const t = useTranslations("polar");
    const [editing, setEditing] = useState<{ name: string; body: string; fresh: boolean } | null>(
        null
    );
    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-sm text-muted-foreground">{t("alwaysOn.memoryHint")}</p>
                <ImportNotesButton send={send} />
                <ui.Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditing({ name: "", body: "", fresh: true })}
                >
                    {t("alwaysOn.addNote")}
                </ui.Button>
            </div>
            {notes.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("alwaysOn.noNotes")}</p>
            ) : null}
            <ul className="divide-y divide-border">
                {notes.map((note) => (
                    <li key={note.id} className="flex items-start gap-2 py-2">
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium" title={note.name}>
                                {note.name}
                            </p>
                            <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                                {note.body}
                            </p>
                        </div>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("alwaysOn.editNote", { name: note.name })}
                            onClick={() => setEditing({ ...note, fresh: false })}
                        >
                            <Pencil className="size-3.5" />
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("alwaysOn.forgetNote", { name: note.name })}
                            onClick={() => void send({ action: "forget", noteId: note.id })}
                        >
                            <Trash2 className="size-3.5" />
                        </ui.Button>
                    </li>
                ))}
            </ul>
            <ui.Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
                <ui.DialogContent aria-describedby={undefined}>
                    <ui.DialogHeader>
                        <ui.DialogTitle>
                            {t(editing?.fresh ? "alwaysOn.addNote" : "alwaysOn.note")}
                        </ui.DialogTitle>
                    </ui.DialogHeader>
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={async (event) => {
                            event.preventDefault();
                            if (!editing?.name.trim() || !editing.body.trim()) return;
                            if (
                                await send({
                                    action: "note",
                                    name: editing.name,
                                    body: editing.body
                                })
                            )
                                setEditing(null);
                        }}
                    >
                        <ui.Input
                            aria-label={t("alwaysOn.fields.name")}
                            placeholder={t("alwaysOn.fields.name")}
                            value={editing?.name ?? ""}
                            maxLength={NOTE_NAME_MAX}
                            disabled={!editing?.fresh}
                            onChange={(event) =>
                                setEditing((now) => now && { ...now, name: event.target.value })
                            }
                        />
                        <ui.Textarea
                            rows={5}
                            aria-label={t("alwaysOn.note")}
                            value={editing?.body ?? ""}
                            maxLength={NOTE_BODY_MAX}
                            onChange={(event) =>
                                setEditing((now) => now && { ...now, body: event.target.value })
                            }
                        />
                        <ui.DialogFooter>
                            <ui.Button
                                type="submit"
                                disabled={!editing?.name.trim() || !editing?.body.trim()}
                            >
                                {t("alwaysOn.save")}
                            </ui.Button>
                        </ui.DialogFooter>
                    </form>
                </ui.DialogContent>
            </ui.Dialog>
        </div>
    );
}
