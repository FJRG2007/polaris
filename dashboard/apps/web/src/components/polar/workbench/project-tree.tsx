"use client";

/**
 * The person's Code sessions under the repository each works on: what it is
 * called, what it is doing, which agent does it and when it last moved. A
 * press previews one in a tab, a double press keeps it, and the middle button
 * opens it beside.
 */

import Link from "next/link";
import dynamic from "next/dynamic";
import * as ui from "@polaris/ui";
import { agentCliById } from "@polaris/core";
import { AgentLogo } from "@/components/logos";
import type { PolarCodeRow } from "@/lib/polar/code";
import { RelativeTime } from "@/components/relative-time";
import * as projects from "@/lib/polar/workbench/projects";
import { readStored, writeStored } from "@/lib/polar/stored";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PolarCodeHistory } from "@/components/polar/polar-code";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionActivity } from "@/lib/polar/code-activity-shape";
import { sessionTabState, StateMark } from "@/components/polar/workbench/tab-state";
import { SessionActivityLines, useSessionsActivity } from "@/components/polar/workbench/activity";
import {
    ArrowDownWideNarrow,
    ChevronRight,
    Columns2,
    Ellipsis,
    FolderGit2,
    GitBranch,
    LayoutGrid,
    ListFilter,
    MonitorCog,
    Pencil,
    Plus,
    Share2,
    Trash2
} from "lucide-react";

const ShareDialog = dynamic(
    () => import("@/components/access/share-dialog").then((module) => module.ShareDialog),
    { ssr: false }
);

const SORT_KEY = "polar.bench.sort";
const FOLDED_KEY = "polar.bench.folded";
/** Sessions a project shows before "Show more". */
const SHOWN = 8;

export const SIDE_ACTION =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11 [&_svg]:size-3.5";

export interface OpenFromList {
    (target: TabTarget, how: { title: string; preview?: boolean; beside?: boolean }): void;
}

/** A sidebar section's heading, which stays in view while its rows scroll. */
export function SideHeading({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
    return (
        <div className="sticky top-0 z-10 flex h-8 items-center gap-0.5 bg-muted ps-2 pe-1 text-[0.8125rem] font-medium text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{children}</span>
            {actions}
        </div>
    );
}

export function ProjectTree({
    history,
    canManage,
    unread,
    current,
    openTabs,
    onOpen,
    onNew
}: {
    history: PolarCodeHistory;
    /** Whether sessions can be started, renamed and stopped here. */
    canManage: boolean;
    /** Sessions that finished since they were last looked at. */
    unread: ReadonlySet<string>;
    /** The session on screen. */
    current: string | null;
    /** Sessions with a tab. */
    openTabs: ReadonlySet<string>;
    onOpen: OpenFromList;
    onNew: () => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const { rows, more, loadingMore, loadMore } = history;
    const [sort, setSort] = useState<projects.SessionSort>("recent");
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
    const [renaming, setRenaming] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<PolarCodeRow | null>(null);
    const [sharing, setSharing] = useState<PolarCodeRow | null>(null);
    useEffect(() => {
        const kept = readStored(SORT_KEY);
        if (projects.SORTS.some((each) => each === kept)) setSort(kept as projects.SessionSort);
        setFolded(new Set((readStored(FOLDED_KEY) ?? "").split("\n").filter(Boolean)));
    }, []);
    const groups = useMemo(
        () => projects.projectGroups(rows ?? [], sort, unread),
        [rows, sort, unread]
    );
    const activity = useSessionsActivity(
        useMemo(
            () =>
                (rows ?? [])
                    .filter((row) => ["starting", "working", "waiting"].includes(row.state))
                    .map((row) => row.id),
            [rows]
        )
    );
    const fold = (repo: string) =>
        setFolded((now) => {
            const next = new Set(now);
            // A session with no repository has no name to be remembered by.
            const key = repo || "-";
            if (!next.delete(key)) next.add(key);
            writeStored(FOLDED_KEY, [...next].join("\n"));
            return next;
        });

    return (
        <section aria-label={t("bench.projects")} className="flex flex-col pb-2">
            <SideHeading
                actions={
                    <>
                        <ui.DropdownMenu>
                            <ui.DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    className={SIDE_ACTION}
                                    aria-label={t("bench.sort.title")}
                                    title={t("bench.sort.title")}
                                >
                                    <ArrowDownWideNarrow />
                                </button>
                            </ui.DropdownMenuTrigger>
                            <ui.DropdownMenuContent align="end" className="min-w-52">
                                {projects.SORTS.map((each) => (
                                    <ui.DropdownMenuItem
                                        key={each}
                                        role="menuitemradio"
                                        aria-checked={sort === each}
                                        onSelect={() => {
                                            setSort(each);
                                            writeStored(SORT_KEY, each);
                                        }}
                                        className={ui.cn(sort === each && "font-medium text-foreground")}
                                    >
                                        {t(`bench.sort.${each}`)}
                                    </ui.DropdownMenuItem>
                                ))}
                                <ui.DropdownMenuSeparator />
                                <ui.DropdownMenuItem asChild>
                                    <Link href="/polar/board" prefetch={false}>
                                        <LayoutGrid />
                                        {t("history.openBoard")}
                                    </Link>
                                </ui.DropdownMenuItem>
                                <ui.DropdownMenuItem asChild>
                                    <Link href="/polar/sessions" prefetch={false}>
                                        <ListFilter />
                                        {t("sessionLifecycle.sessions.short")}
                                    </Link>
                                </ui.DropdownMenuItem>
                            </ui.DropdownMenuContent>
                        </ui.DropdownMenu>
                        {canManage ? (
                            <button
                                type="button"
                                className={SIDE_ACTION}
                                aria-label={t("code.newTask")}
                                title={t("code.newTask")}
                                onClick={onNew}
                            >
                                <Plus />
                            </button>
                        ) : null}
                    </>
                }
            >
                {t("bench.projects")}
            </SideHeading>
            {rows === null ? (
                <div className="space-y-1.5 px-2" aria-busy>
                    {[0, 1, 2].map((key) => (
                        <ui.Skeleton key={key} className="h-[52px] w-full rounded-lg" />
                    ))}
                </div>
            ) : groups.length === 0 ? (
                <p className="px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
                    {t("code.empty")}
                </p>
            ) : (
                groups.map((group) => {
                    const closed = folded.has(group.repo || "-");
                    const all = whole.has(group.repo) || group.rows.length <= SHOWN + 1;
                    const list = all ? group.rows : group.rows.slice(0, SHOWN);
                    const name = group.repo ? group.label : t("bench.noRepo");
                    return (
                        <div key={group.repo || "-"} role="group" aria-label={name}>
                            <button
                                type="button"
                                aria-expanded={!closed}
                                title={group.repo || name}
                                onClick={() => fold(group.repo)}
                                className="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-start text-[0.8125rem] font-medium text-foreground hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
                            >
                                <RepoMark repo={group.repo} />
                                <span className="min-w-0 truncate" title={name}>{name}</span>
                                <ChevronRight
                                    className={ui.cn(
                                        "size-3 shrink-0 text-muted-foreground transition-transform",
                                        !closed && "rotate-90"
                                    )}
                                />
                                {closed ? (
                                    <span className="ms-auto text-[0.6875rem] font-normal text-muted-foreground">
                                        {group.rows.length}
                                    </span>
                                ) : null}
                            </button>
                            {closed
                                ? null
                                : list.map((row) => (
                                      <SessionCard
                                          key={row.id}
                                          row={row}
                                          activity={activity.get(row.id)}
                                          unread={unread.has(row.id)}
                                          current={row.id === current}
                                          hasTab={openTabs.has(row.id)}
                                          canManage={canManage}
                                          renaming={renaming === row.id}
                                          onOpen={onOpen}
                                          onRename={() => setRenaming(row.id)}
                                          onRenamed={(title) => {
                                              setRenaming(null);
                                              if (!title || title === row.title) return;
                                              void history.rename(row.id, title).then((ok) => {
                                                  if (!ok) toast.show({ title: t("history.renameFailed") });
                                              });
                                          }}
                                          onShare={() => setSharing(row)}
                                          onDelete={() => setDeleting(row)}
                                      />
                                  ))}
                            {!closed && !all ? (
                                <button
                                    type="button"
                                    onClick={() => setWhole((now) => new Set(now).add(group.repo))}
                                    className="w-full rounded-lg px-2 py-1 text-start text-xs text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                                >
                                    {t("bench.showMore", { count: group.rows.length - SHOWN })}
                                </button>
                            ) : null}
                        </div>
                    );
                })
            )}
            {more ? (
                <button
                    type="button"
                    disabled={loadingMore}
                    onClick={loadMore}
                    className="mt-1 w-full rounded-lg px-2 py-1.5 text-start text-xs text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                >
                    {t("history.more")}
                </button>
            ) : null}
            {deleting ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeleting(null))}
                    name={deleting.title}
                    requireTyping={false}
                    kind={t("code.session")}
                    title={t("code.deleteTitle")}
                    question={t(deleting.live ? "code.deleteLiveQuestion" : "code.deleteQuestion", {
                        title: deleting.title
                    })}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        const { id } = deleting;
                        setDeleting(null);
                        void history.remove(id).then((ok) => {
                            if (!ok) toast.show({ title: t("code.deleteFailed") });
                        });
                    }}
                />
            ) : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setSharing(null))}
                    subject="agents.session"
                    subjectId={sharing.id}
                    name={sharing.title}
                />
            ) : null}
        </section>
    );
}

/** A repository's two letters, as its owner's avatar would be. */
function RepoMark({ repo }: { repo: string }) {
    if (!repo) return <MonitorCog className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    const words = (repo.split("/").at(-1) ?? repo).split(/[-_. ]+/).filter(Boolean);
    const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "").slice(0, 2);
    return letters ? (
        <span
            aria-hidden
            className="flex size-[18px] shrink-0 items-center justify-center rounded bg-primary/15 text-[0.5625rem] font-semibold uppercase text-foreground"
        >
            {letters}
        </span>
    ) : (
        <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
}

function SessionCard({
    row,
    activity,
    unread,
    current,
    hasTab,
    canManage,
    renaming,
    onOpen,
    onRename,
    onRenamed,
    onShare,
    onDelete
}: {
    row: PolarCodeRow;
    /** What it is doing, while it runs. */
    activity: SessionActivity | undefined;
    unread: boolean;
    current: boolean;
    hasTab: boolean;
    canManage: boolean;
    renaming: boolean;
    onOpen: OpenFromList;
    onRename: () => void;
    onRenamed: (title: string | null) => void;
    onShare: () => void;
    onDelete: () => void;
}) {
    const t = useTranslations("polar");
    const state = sessionTabState(row.state, unread);
    const busy = state === "working" || state === "asking";
    const target: TabTarget = { kind: "session", sessionId: row.id };
    const agent = row.cli ? (agentCliById(row.cli)?.label ?? row.cli) : null;
    const renames = useRef(false);
    const afterMenu = (event: Event) => {
        if (!renames.current) return;
        event.preventDefault();
        renames.current = false;
        onRename();
    };
    const menu = (Item: typeof ui.DropdownMenuItem | typeof ui.ContextMenuItem) => (
        <>
            <Item onSelect={() => onOpen(target, { title: row.title, beside: true })}>
                <Columns2 />
                {t("bench.openBeside")}
            </Item>
            {canManage ? (
                <Item
                    onSelect={() => {
                        renames.current = true;
                    }}
                >
                    <Pencil />
                    {t("history.rename")}
                </Item>
            ) : null}
            <Item onSelect={onShare}>
                <Share2 />
                {t("history.share")}
            </Item>
            {canManage || !row.live ? (
                <Item variant="danger" onSelect={onDelete}>
                    <Trash2 />
                    {t(row.live ? "code.deleteLive" : "history.delete")}
                </Item>
            ) : null}
        </>
    );
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>
                <div
                    data-current={current || undefined}
                    className={ui.cn(
                        "group/card relative my-px flex min-w-0 flex-col gap-1 rounded-lg px-2 py-1.5 transition-colors duration-fast",
                        current ? "bg-foreground/10" : "hover:bg-foreground/[0.06]"
                    )}
                >
                    <div className="flex h-5 min-w-0 items-center gap-2">
                        {renaming ? (
                            <CardRename title={row.title} onDone={onRenamed} />
                        ) : (
                            <button
                                type="button"
                                aria-current={current ? "true" : undefined}
                                title={row.title}
                                onClick={() => onOpen(target, { title: row.title, preview: !hasTab })}
                                onDoubleClick={() => onOpen(target, { title: row.title })}
                                onAuxClick={(event) => {
                                    if (event.button === 1)
                                        onOpen(target, { title: row.title, beside: true });
                                }}
                                className={ui.cn(
                                    "min-w-0 flex-1 truncate text-start text-[0.8125rem] outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-1 focus-visible:after:ring-ring",
                                    unread || state === "asking"
                                        ? "font-semibold text-foreground"
                                        : "text-foreground"
                                )}
                            >
                                {row.title || t("board.untitled")}
                            </button>
                        )}
                        <span className="relative flex shrink-0 items-center justify-end">
                            <span className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground group-focus-within/card:opacity-0 group-hover/card:opacity-0 [@media(pointer:coarse)]:pe-10 [@media(pointer:coarse)]:opacity-100">
                                {busy ? null : <RelativeTime iso={row.lastAt ?? row.createdAt} micro />}
                                {state === "off" || state === "done" ? null : <StateMark state={state} />}
                            </span>
                            <ui.DropdownMenu>
                                <ui.DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label={t("history.options")}
                                        className={ui.cn(
                                            SIDE_ACTION,
                                            "absolute -end-1 z-[1] opacity-0 focus-visible:opacity-100 group-hover/card:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
                                        )}
                                    >
                                        <Ellipsis />
                                    </button>
                                </ui.DropdownMenuTrigger>
                                <ui.DropdownMenuContent align="end" onCloseAutoFocus={afterMenu}>
                                    {menu(ui.DropdownMenuItem)}
                                </ui.DropdownMenuContent>
                            </ui.DropdownMenu>
                        </span>
                    </div>
                    <div className="flex h-4 min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                        {row.cli && agent ? (
                            <span className="flex shrink-0 items-center" title={agent}>
                                <AgentLogo id={row.cli} label={agent} className="size-3.5" />
                            </span>
                        ) : null}
                        {row.branch ? (
                            <>
                                <GitBranch className="size-3 shrink-0" aria-hidden />
                                <span className="min-w-0 truncate font-mono" title={row.branch}>
                                    {row.branch}
                                </span>
                            </>
                        ) : (
                            <span className="min-w-0 truncate" title={row.stateLabel}>{row.stateLabel}</span>
                        )}
                    </div>
                    {activity ? <SessionActivityLines activity={activity} /> : null}
                </div>
            </ui.ContextMenuTrigger>
            <ui.ContextMenuContent onCloseAutoFocus={afterMenu}>
                {menu(ui.ContextMenuItem)}
            </ui.ContextMenuContent>
        </ui.ContextMenu>
    );
}

function CardRename({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
    const t = useTranslations("polar");
    const [name, setName] = useState(title);
    const done = useRef(false);
    const finish = (value: string | null) => {
        if (done.current) return;
        done.current = true;
        onDone(value);
    };
    return (
        <input
            autoFocus
            value={name}
            maxLength={200}
            aria-label={t("history.rename")}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => finish(name.trim())}
            onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) finish(name.trim());
                if (event.key === "Escape") finish(null);
            }}
            className="relative z-[1] h-5 min-w-0 flex-1 rounded bg-background px-1 text-[0.8125rem] text-foreground outline-none ring-1 ring-ring"
        />
    );
}
