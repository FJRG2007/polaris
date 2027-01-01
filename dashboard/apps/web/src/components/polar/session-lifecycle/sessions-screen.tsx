"use client";

/**
 * Polar Code's Sessions screen: every session the person started, a page at
 * a time, narrowed on the server by view (active or archived), status, one of
 * their tags and words in the title. From a row: open it, tag it, archive or
 * bring it back, send it a message. A tag picked in the filter can be renamed
 * or removed across every session at once.
 *
 * Filters are drawn from `Select`s - the tags are data and can be many - and
 * the list never holds more than the pages somebody asked for.
 */

import { PAGE_COLUMN } from "@/lib/polar/page-column";
import Link from "next/link";
import * as ui from "@polaris/ui";
import {
    Archive,
    ArchiveRestore,
    CalendarClock,
    LayoutGrid,
    ListFilter,
    MessageSquare,
    Tags,
    Trash2
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RowActions } from "@/components/polar/row-actions";
import { RelativeTime } from "@/components/relative-time";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";
import { TagEditor } from "@/components/polar/session-lifecycle/tag-editor";
import { SendToSessionDialog } from "@/components/polar/session-lifecycle/send-dialog";
import { useSessionTagList } from "@/components/polar/session-lifecycle/use-session-tags";
import {
    postLifecycle,
    readLifecycle
} from "@/components/polar/session-lifecycle/lifecycle-client";
import {
    SESSION_STATUS_FILTERS,
    sessionTagSchema,
    type SessionListRow,
    type SessionListView,
    type SessionStatusFilter
} from "@/lib/agents/session-lifecycle-shared";

const ALL = "all";
const NO_TAG = "__none__";

interface Filters {
    view: SessionListView;
    status: SessionStatusFilter;
    tag: string | null;
    q: string;
}

function queryOf(filters: Filters, after: string | null): Record<string, string> {
    return {
        view: filters.view,
        status: filters.status,
        ...(filters.tag ? { tag: filters.tag } : {}),
        ...(filters.q.trim() ? { q: filters.q.trim() } : {}),
        ...(after ? { after } : {})
    };
}

/** The badge a row's state reads as. Pure. */
export function rowTone(
    row: Pick<SessionListRow, "failed" | "live" | "state" | "paused">
): "danger" | "primary" | "warning" | "neutral" {
    if (row.failed) return "danger";
    if (row.paused) return "neutral";
    if (row.state === "waiting") return "warning";
    return row.live ? "primary" : "neutral";
}

export function SessionsScreen({
    canManage,
    initialView = "active"
}: {
    canManage: boolean;
    initialView?: SessionListView;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [filters, setFilters] = useState<Filters>({
        view: initialView,
        status: ALL,
        tag: null,
        q: ""
    });
    const [typed, setTyped] = useState("");
    const [rows, setRows] = useState<SessionListRow[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [tagging, setTagging] = useState<SessionListRow | null>(null);
    const [sending, setSending] = useState<SessionListRow | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [deletingTag, setDeletingTag] = useState<string | null>(null);
    const { tags, reload: reloadTags } = useSessionTagList();
    const reading = useRef<AbortController | null>(null);

    // Typing settles before the list is read again.
    useEffect(() => {
        const timer = setTimeout(
            () =>
                setFilters((current) => (current.q === typed ? current : { ...current, q: typed })),
            300
        );
        return () => clearTimeout(timer);
    }, [typed]);

    const read = useCallback(async (current: Filters) => {
        reading.current?.abort();
        const controller = new AbortController();
        reading.current = controller;
        try {
            const answer = await readLifecycle<{
                rows?: SessionListRow[];
                next?: string | null;
                error?: string;
            }>("/api/polar/code/sessions", queryOf(current, null), controller.signal);
            if (controller.signal.aborted) return;
            if (answer.error) throw new Error(answer.error);
            setRows(answer.rows ?? []);
            setNext(answer.next ?? null);
            setFailed(false);
        } catch {
            if (!controller.signal.aborted) setFailed(true);
        }
    }, []);

    useEffect(() => {
        setRows(null);
        void read(filters);
        return () => reading.current?.abort();
    }, [filters, read]);

    const loadMore = async () => {
        if (!next) return;
        setLoadingMore(true);
        try {
            const answer = await readLifecycle<{ rows?: SessionListRow[]; next?: string | null }>(
                "/api/polar/code/sessions",
                queryOf(filters, next)
            );
            setRows((current) => {
                const seen = new Set((current ?? []).map((row) => row.id));
                return [
                    ...(current ?? []),
                    ...(answer.rows ?? []).filter((row) => !seen.has(row.id))
                ];
            });
            setNext(answer.next ?? null);
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        } finally {
            setLoadingMore(false);
        }
    };

    const removal = ui.useOptimisticRemove(rows ?? [], (row) => row.id);

    /** It leaves the view it was in at once, and comes back if it was refused. */
    const archive = async (row: SessionListRow, archived: boolean) => {
        await removal.remove(
            row.id,
            () =>
                postLifecycle<{ ok: boolean; error?: string }>("/api/polar/code/archive", {
                    action: archived ? "archive" : "unarchive",
                    sessionId: row.id
                }),
            {
                failure: t("sessionLifecycle.errors.failed"),
                onRemoved: () => {
                    setRows((current) => current?.filter((entry) => entry.id !== row.id) ?? current);
                    toast.show({
                        title: archived
                            ? t("sessionLifecycle.archive.done")
                            : t("sessionLifecycle.archive.restored")
                    });
                }
            }
        );
    };

    const [purging, setPurging] = useState<SessionListRow | null>(null);
    const purge = async (row: SessionListRow) => {
        await removal.remove(
            row.id,
            () =>
                postLifecycle<{ ok: boolean; error?: string }>("/api/polar/code/purge", {
                    sessionId: row.id
                }),
            {
                failure: t("sessionLifecycle.purge.failed"),
                onRemoved: () =>
                    setRows((current) => current?.filter((entry) => entry.id !== row.id) ?? current)
            }
        );
    };

    const tagOptions = useMemo(
        () => [
            { value: NO_TAG, label: t("sessionLifecycle.filters.allTags") },
            ...(tags ?? []).map((tag) => ({ value: tag, label: tag }))
        ],
        [t, tags]
    );
    const statusOptions = useMemo(
        () =>
            SESSION_STATUS_FILTERS.map((status) => ({
                value: status,
                label: t(`sessionLifecycle.status.${status}`)
            })),
        [t]
    );
    const narrowed = filters.status !== ALL || filters.tag !== null || filters.q.trim() !== "";

    return (
        <div className={PAGE_COLUMN}>
            <CodeScreenHeader icon={<ListFilter />} title={t("sessionLifecycle.sessions.title")}>
                <ui.Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                >
                    <Link href="/polar/board" prefetch={false}>
                        <LayoutGrid className="size-4" aria-hidden />
                        {t("history.openBoard")}
                    </Link>
                </ui.Button>
                <ui.Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                >
                    <Link href="/polar/scheduled" prefetch={false}>
                        <CalendarClock className="size-4" aria-hidden />
                        {t("sessionLifecycle.scheduled.short")}
                    </Link>
                </ui.Button>
            </CodeScreenHeader>

            <div className="flex min-w-0 flex-col gap-2">
                <ui.SegmentedControl<SessionListView>
                    value={filters.view}
                    onValueChange={(view) => setFilters((current) => ({ ...current, view }))}
                    options={[
                        { value: "active", label: t("sessionLifecycle.sessions.active") },
                        { value: "archived", label: t("sessionLifecycle.sessions.archived") }
                    ]}
                    aria-label={t("sessionLifecycle.sessions.viewLabel")}
                    className="self-start"
                />
                <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)_minmax(0,12rem)] [@media(pointer:coarse)]:[&_button]:min-h-11">
                    <ui.Input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        placeholder={t("sessionLifecycle.sessions.search")}
                        aria-label={t("sessionLifecycle.sessions.search")}
                        maxLength={100}
                        className="col-span-2 sm:col-span-1"
                    />
                    <ui.Select
                        value={filters.status}
                        onValueChange={(value) =>
                            setFilters((current) => ({
                                ...current,
                                status: value as SessionStatusFilter
                            }))
                        }
                        options={statusOptions}
                        aria-label={t("sessionLifecycle.filters.status")}
                    />
                    <ui.Select
                        value={filters.tag ?? NO_TAG}
                        onValueChange={(value) =>
                            setFilters((current) => ({
                                ...current,
                                tag: value === NO_TAG ? null : value
                            }))
                        }
                        options={tagOptions}
                        aria-label={t("sessionLifecycle.filters.tag")}
                        disabled={tags === null}
                    />
                </div>
                {filters.tag && canManage ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <Tags className="size-3.5" aria-hidden />
                        <span className="truncate">
                            {t("sessionLifecycle.tags.selected", { tag: filters.tag })}
                        </span>
                        <ui.Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setRenaming(filters.tag)}
                        >
                            {t("sessionLifecycle.tags.rename")}
                        </ui.Button>
                        <ui.Button
                            variant="ghost"
                            size="xs"
                            onClick={() => setDeletingTag(filters.tag)}
                        >
                            {t("sessionLifecycle.tags.deleteEverywhere")}
                        </ui.Button>
                    </div>
                ) : null}
            </div>

            {failed && rows === null ? (
                <ui.EmptyState
                    title={t("sessionLifecycle.errors.loadFailed")}
                    action={
                        <ui.Button variant="outline" size="sm" onClick={() => void read(filters)}>
                            {t("code.retry")}
                        </ui.Button>
                    }
                />
            ) : rows === null ? (
                <div className="flex flex-col gap-2" aria-busy>
                    {[0, 1, 2, 3].map((key) => (
                        <ui.Skeleton key={key} className="h-14 w-full" />
                    ))}
                </div>
            ) : removal.items.length === 0 ? (
                <ui.EmptyState
                    icon={filters.view === "archived" ? <Archive /> : <ListFilter />}
                    title={
                        narrowed
                            ? t("sessionLifecycle.sessions.noMatch")
                            : filters.view === "archived"
                              ? t("sessionLifecycle.sessions.noArchived")
                              : t("sessionLifecycle.sessions.empty")
                    }
                />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {removal.items.map((row) => (
                        <li
                            key={row.id}
                            className="relative flex min-w-0 items-start gap-2 px-3 py-2.5 hover:bg-card-hover sm:items-center"
                        >
                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                                <Link
                                    href={`/polar?session=${encodeURIComponent(row.id)}`}
                                    prefetch={false}
                                    className="text-[0.875rem] font-medium after:absolute after:inset-0 hover:underline pointer-coarse:py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    title={row.title}
                                >
                                    <span className="block truncate">{row.title}</span>
                                </Link>
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                    <ui.Badge variant={rowTone(row)}>
                                        {row.failed
                                            ? t("sessionLifecycle.status.failed")
                                            : row.paused
                                              ? t("machine.state.paused")
                                              : row.stateLabel}
                                    </ui.Badge>
                                    {row.repo ? (
                                        <span className="max-w-[14rem] truncate" title={row.repo}>
                                            {row.repo}
                                        </span>
                                    ) : null}
                                    <RelativeTime iso={row.createdAt} />
                                    {row.tags.map((tag) => (
                                        <button
                                            key={tag}
                                            type="button"
                                            onClick={() =>
                                                setFilters((current) => ({ ...current, tag }))
                                            }
                                            className="relative z-10 max-w-[10rem] truncate rounded border border-border px-1 text-[0.6875rem] hover:text-foreground [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:px-2"
                                            title={t("sessionLifecycle.tags.filterBy", { tag })}
                                        >
                                            {tag}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {canManage ? (
                                <RowActions
                                    moreLabel={t("sessionLifecycle.rowMenu")}
                                    actions={[
                                        {
                                            id: "tags",
                                            label: t("sessionLifecycle.tags.edit"),
                                            Icon: Tags,
                                            onSelect: () => setTagging(row)
                                        },
                                        {
                                            id: "send",
                                            label: t("sessionLifecycle.send.title"),
                                            Icon: MessageSquare,
                                            onSelect: () => setSending(row)
                                        },
                                        row.archived
                                            ? {
                                                  id: "restore",
                                                  label: t("sessionLifecycle.archive.unarchive"),
                                                  Icon: ArchiveRestore,
                                                  onSelect: () => void archive(row, false)
                                              }
                                            : {
                                                  id: "archive",
                                                  label: row.live
                                                      ? t("sessionLifecycle.archive.live")
                                                      : t("sessionLifecycle.archive.archive"),
                                                  Icon: Archive,
                                                  disabled: row.live,
                                                  onSelect: () => void archive(row, true)
                                              },
                                        ...(row.archived
                                            ? [
                                                  {
                                                      id: "purge",
                                                      label: t("sessionLifecycle.purge.action"),
                                                      Icon: Trash2,
                                                      onSelect: () => setPurging(row)
                                                  }
                                              ]
                                            : [])
                                    ]}
                                />
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {filters.view === "archived" && (rows?.length ?? 0) >= 30 ? (
                <p className="text-xs text-muted-foreground">{t("sessionLifecycle.purge.many")}</p>
            ) : null}
            <ui.ConfirmDeleteDialog
                open={purging !== null}
                onOpenChange={(open: boolean) => !open && setPurging(null)}
                title={t("sessionLifecycle.purge.title")}
                name={purging?.title ?? ""}
                kind={t("sessionLifecycle.purge.kind")}
                requireTyping={false}
                description={t("sessionLifecycle.purge.body")}
                confirmLabel={t("sessionLifecycle.purge.action")}
                onConfirm={async () => {
                    const row = purging;
                    setPurging(null);
                    if (row) await purge(row);
                }}
            />
            {next ? (
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className="self-center"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                >
                    {t("history.more")}
                </ui.Button>
            ) : null}

            {tagging ? (
                <ui.Dialog open onOpenChange={(open) => (open ? undefined : setTagging(null))}>
                    <ui.DialogContent className="sm:max-w-md">
                        <ui.DialogHeader>
                            <ui.DialogTitle>{t("sessionLifecycle.tags.edit")}</ui.DialogTitle>
                            <ui.DialogDescription className="truncate" title={tagging.title}>
                                {tagging.title}
                            </ui.DialogDescription>
                        </ui.DialogHeader>
                        <TagEditor
                            sessionId={tagging.id}
                            tags={tagging.tags}
                            onChange={(next) => {
                                setTagging({ ...tagging, tags: next });
                                setRows(
                                    (current) =>
                                        current?.map((row) =>
                                            row.id === tagging.id ? { ...row, tags: next } : row
                                        ) ?? current
                                );
                                reloadTags();
                            }}
                        />
                    </ui.DialogContent>
                </ui.Dialog>
            ) : null}
            {sending ? (
                <SendToSessionDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setSending(null))}
                    from={null}
                    to={sending.id}
                />
            ) : null}
            {renaming ? (
                <RenameTagDialog
                    tag={renaming}
                    onClose={() => setRenaming(null)}
                    onRenamed={(to) => {
                        setRenaming(null);
                        reloadTags();
                        setFilters((current) => ({ ...current, tag: to }));
                    }}
                />
            ) : null}
            {deletingTag ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeletingTag(null))}
                    name={deletingTag}
                    requireTyping={false}
                    kind={t("sessionLifecycle.tags.kind")}
                    title={t("sessionLifecycle.tags.deleteTitle")}
                    question={t("sessionLifecycle.tags.deleteQuestion", { tag: deletingTag })}
                    confirmLabel={t("sessionLifecycle.tags.deleteConfirm")}
                    onConfirm={async () => {
                        const tag = deletingTag;
                        setDeletingTag(null);
                        try {
                            await postLifecycle("/api/polar/code/tags", { action: "delete", tag });
                            reloadTags();
                            setFilters((current) => ({ ...current, tag: null }));
                        } catch {
                            toast.show({ title: t("sessionLifecycle.errors.failed") });
                        }
                    }}
                />
            ) : null}
        </div>
    );
}

function RenameTagDialog({
    tag,
    onClose,
    onRenamed
}: {
    tag: string;
    onClose: () => void;
    onRenamed: (to: string) => void;
}) {
    const t = useTranslations("polar");
    const [to, setTo] = useState(tag);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const parsed = sessionTagSchema.safeParse(to);
    const save = async () => {
        if (!parsed.success) {
            setError(t("sessionLifecycle.errors.tagInvalid"));
            return;
        }
        setBusy(true);
        try {
            const answer = await postLifecycle<{ changed?: number; error?: string }>(
                "/api/polar/code/tags",
                {
                    action: "rename",
                    from: tag,
                    to: parsed.data
                }
            );
            if (answer.error) setError(answer.error);
            else onRenamed(parsed.data);
        } catch {
            setError(t("sessionLifecycle.errors.failed"));
        } finally {
            setBusy(false);
        }
    };
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent className="sm:max-w-md">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("sessionLifecycle.tags.renameTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>
                        {t("sessionLifecycle.tags.renameHint", { tag })}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                <ui.Input
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                    aria-label={t("sessionLifecycle.tags.newName")}
                    maxLength={64}
                    disabled={busy}
                />
                {error ? (
                    <p role="alert" className="text-xs text-danger-ink">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t("sessionLifecycle.cancel")}
                    </ui.Button>
                    <ui.Button onClick={() => void save()} disabled={busy || !parsed.success}>
                        {t("sessionLifecycle.tags.rename")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
