"use client";

/**
 * The inbox of scheduled runs: what each one found, the unread ones marked,
 * filtered by task and repository. Opening a run reads it; a run can be put
 * away and brought back.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { relativeTime } from "@/lib/relative-time";
import { PagedPicker } from "@/components/paged-picker";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { boardOptionsAction } from "@/app/(app)/polar/board/actions";
import type { ScheduleInboxItem } from "@/lib/agents/session-schedule-input";
import { Archive, ArchiveRestore, Inbox, Mail, MailOpen } from "lucide-react";
import { postLifecycle, readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

const ALL = "__all__";
const PATH = "/api/polar/code/schedules/inbox";

interface Page {
    items?: ScheduleInboxItem[];
    next?: string | null;
    unread?: number;
    error?: string;
}

export function ScheduleInbox({
    tasks,
    onUnread
}: {
    tasks: readonly { id: string; name: string }[];
    onUnread: (count: number) => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const format = useDisplayFormat();
    const [taskId, setTaskId] = useState(ALL);
    const [repoId, setRepoId] = useState(ALL);
    const [unreadOnly, setUnreadOnly] = useState(false);
    const [archived, setArchived] = useState(false);
    const [items, setItems] = useState<ScheduleInboxItem[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    /** The newest request wins: an older filter's page never lands over it. */
    const latest = useRef(0);

    const read = useCallback(
        async (cursor: string | null) => {
            const turn = ++latest.current;
            setBusy(true);
            try {
                const page = await readLifecycle<Page>(PATH, {
                    ...(taskId !== ALL ? { taskId } : {}),
                    ...(repoId !== ALL ? { repoId } : {}),
                    ...(unreadOnly ? { unread: "1" } : {}),
                    ...(archived ? { archived: "1" } : {}),
                    ...(cursor ? { cursor } : {})
                });
                if (turn !== latest.current) return;
                if (page.error || !page.items) throw new Error(page.error);
                const found = page.items;
                setItems((current) => (cursor && current ? [...current, ...found] : found));
                setNext(page.next ?? null);
                onUnread(page.unread ?? 0);
                setFailed(false);
            } catch {
                if (turn === latest.current) setFailed(true);
            } finally {
                if (turn === latest.current) setBusy(false);
            }
        },
        [taskId, repoId, unreadOnly, archived, onUnread]
    );
    useEffect(() => {
        setItems(null);
        void read(null);
    }, [read]);

    const change = async (item: ScheduleInboxItem, action: "read" | "unread" | "archive" | "restore") => {
        const before = items;
        // Shown at once, put back if the server says no.
        setItems((current) =>
            (current ?? []).flatMap((entry) => {
                if (entry.id !== item.id) return [entry];
                if (action === "archive" || action === "restore") return [];
                return [{ ...entry, unread: action === "unread" }];
            })
        );
        try {
            const answer = await postLifecycle<{ ok?: boolean; error?: string }>(PATH, {
                action,
                ids: [item.id]
            });
            if (!answer.ok) throw new Error(answer.error);
            void read(null);
        } catch {
            setItems(before);
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="grid min-w-0 grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
                <ui.Select
                    searchable
                    value={taskId}
                    onValueChange={setTaskId}
                    options={[
                        { value: ALL, label: t("sessionLifecycle.scheduled.inbox.allTasks") },
                        ...tasks.map((task) => ({ value: task.id, label: task.name }))
                    ]}
                    aria-label={t("sessionLifecycle.scheduled.inbox.task")}
                />
                <PagedPicker<{ id: string; name: string }>
                    read={boardOptionsAction}
                    scope={{ kind: "repo" }}
                    cache="polar-scheduled-repos"
                    value={repoId}
                    onValueChange={setRepoId}
                    fixed={[{ value: ALL, label: t("sessionLifecycle.scheduled.inbox.allRepos") }]}
                    placeholder={t("sessionLifecycle.scheduled.repo")}
                    searchPlaceholder={t("code.searchRepos")}
                    emptyText={t("code.noRepoMatch")}
                    aria-label={t("sessionLifecycle.scheduled.repo")}
                />
                <label className="flex items-center gap-1.5 text-[0.8125rem]">
                    <ui.Checkbox checked={unreadOnly} onChange={(event) => setUnreadOnly(event.target.checked)} />
                    {t("sessionLifecycle.scheduled.inbox.unreadOnly")}
                </label>
                <label className="flex items-center gap-1.5 text-[0.8125rem]">
                    <ui.Checkbox checked={archived} onChange={(event) => setArchived(event.target.checked)} />
                    {t("sessionLifecycle.scheduled.inbox.archived")}
                </label>
            </div>

            {failed && items === null ? (
                <ui.EmptyState
                    title={t("sessionLifecycle.errors.loadFailed")}
                    action={
                        <ui.Button variant="outline" size="sm" onClick={() => void read(null)}>
                            {t("code.retry")}
                        </ui.Button>
                    }
                />
            ) : items === null ? (
                <div className="flex flex-col gap-2" aria-busy>
                    {[0, 1, 2].map((key) => (
                        <ui.Skeleton key={key} className="h-16 w-full" />
                    ))}
                </div>
            ) : items.length === 0 ? (
                <ui.EmptyState
                    icon={<Inbox />}
                    title={t("sessionLifecycle.scheduled.inbox.empty")}
                    description={t("sessionLifecycle.scheduled.inbox.emptyHint")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col gap-2">
                    {items.map((item) => (
                        <li key={item.id} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3">
                            <div className="flex min-w-0 items-center gap-2">
                                {item.unread ? (
                                    <span
                                        className="size-2 shrink-0 rounded-full bg-primary"
                                        role="img"
                                        aria-label={t("sessionLifecycle.scheduled.inbox.unread")}
                                    />
                                ) : null}
                                <p
                                    className={ui.cn("min-w-0 flex-1 truncate text-sm", item.unread && "font-medium")}
                                    title={item.taskName}
                                >
                                    {item.taskName}
                                </p>
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="[@media(pointer:coarse)]:size-11"
                                    onClick={() => void change(item, item.unread ? "read" : "unread")}
                                    aria-label={t(
                                        `sessionLifecycle.scheduled.inbox.${item.unread ? "markRead" : "markUnread"}`
                                    )}
                                    title={t(
                                        `sessionLifecycle.scheduled.inbox.${item.unread ? "markRead" : "markUnread"}`
                                    )}
                                >
                                    {item.unread ? (
                                        <MailOpen className="size-4" aria-hidden />
                                    ) : (
                                        <Mail className="size-4" aria-hidden />
                                    )}
                                </ui.Button>
                                <ui.Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="[@media(pointer:coarse)]:size-11"
                                    onClick={() => void change(item, item.archived ? "restore" : "archive")}
                                    aria-label={t(
                                        `sessionLifecycle.scheduled.inbox.${item.archived ? "restore" : "archive"}`
                                    )}
                                    title={t(
                                        `sessionLifecycle.scheduled.inbox.${item.archived ? "restore" : "archive"}`
                                    )}
                                >
                                    {item.archived ? (
                                        <ArchiveRestore className="size-4" aria-hidden />
                                    ) : (
                                        <Archive className="size-4" aria-hidden />
                                    )}
                                </ui.Button>
                            </div>
                            {item.summary ? (
                                <p className="line-clamp-3 break-words text-xs text-muted-foreground" title={item.summary}>
                                    {item.summary}
                                </p>
                            ) : null}
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                <ui.Badge
                                    variant={
                                        item.outcome === "failed" || item.status === "failed"
                                            ? "danger"
                                            : item.status === "skipped"
                                              ? "warning"
                                              : "success"
                                    }
                                >
                                    {item.outcome
                                        ? t(`sessionLifecycle.scheduled.outcome.${item.outcome}`)
                                        : t(`sessionLifecycle.scheduled.status.${item.status}`)}
                                </ui.Badge>
                                {item.repoFullName ? (
                                    <span className="min-w-0 truncate" title={item.repoFullName}>
                                        {item.repoFullName}
                                    </span>
                                ) : null}
                                <span title={format.dateTime(item.at)}>{relativeTime(item.at, format)}</span>
                                {item.sessionId ? (
                                    <Link
                                        href={`/polar?session=${encodeURIComponent(item.sessionId)}`}
                                        prefetch={false}
                                        className="text-primary hover:underline"
                                        onClick={() => item.unread && void change(item, "read")}
                                    >
                                        {t("sessionLifecycle.scheduled.openSession")}
                                    </Link>
                                ) : null}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {next && items?.length ? (
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className="self-center"
                    disabled={busy}
                    onClick={() => void read(next)}
                >
                    {t("sessionLifecycle.scheduled.inbox.more")}
                </ui.Button>
            ) : null}
        </div>
    );
}
