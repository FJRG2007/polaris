"use client";

/**
 * Every project with what belongs to it: the Code sessions on its repository
 * and the chats filed under it, over them what is pinned. Grouped, ordered and
 * filtered as the person left it; several sessions can be chosen and acted on
 * at once, the way the chats are.
 */

import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { TreeMenu } from "./tree-menu";
import type { PolarCodeRow } from "@/lib/polar/code";
import * as tree from "@/lib/polar/workbench/projects";
import * as pick from "@/components/polar/thread-selection";
import { readStored, writeStored } from "@/lib/polar/stored";
import { Archive, FolderPlus, Pin, Plus, Trash2, X } from "lucide-react";
import { ProjectHeading, type ProjectSlot } from "./project-heading";
import { sessionPlacer, SIDE_ACTION, SideHeading, type OpenFromList } from "./side";
import { SidebarKept } from "./sidebar-kept";
import { SessionCard, type SessionActions } from "./session-card";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PolarCodeHistory } from "@/components/polar/polar-code";
import { useSessionsActivity } from "@/components/polar/workbench/activity";
import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const ShareDialog = dynamic(
    () => import("@/components/access/share-dialog").then((module) => module.ShareDialog),
    { ssr: false }
);

const VIEW_KEY = "polar.bench.view";
const FOLDED_KEY = "polar.bench.folded";
/** Before the key of a group somebody opened. */
const OPENED = "+";
/** Sessions a project shows before "Show more". */
const SHOWN = 8;
const NO_ROWS: readonly PolarCodeRow[] = [];

export function ProjectTree({
    history,
    slot,
    canManage,
    unread,
    current,
    openTabs,
    onOpen,
    onNew,
    onUnread
}: {
    /** Null when Code is not open to this account: the projects are its chats. */
    history: PolarCodeHistory | null;
    slot: ProjectSlot;
    /** Whether sessions can be started, renamed and stopped here. */
    canManage: boolean;
    /** Sessions that finished since they were last looked at. */
    unread: ReadonlySet<string>;
    /** The session on screen. */
    current: string | null;
    /** Sessions with a tab. */
    openTabs: ReadonlySet<string>;
    onOpen: OpenFromList;
    /** A new task, on a repository when one is given. */
    onNew: (repo: string | null) => void;
    onUnread: (ids: readonly string[], unread: boolean) => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const rows = history ? history.rows : NO_ROWS;
    const kept = useContext(SidebarKept);
    const [view, setView] = useState<tree.TreeView>(tree.FIRST_VIEW);
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
    const [renaming, setRenaming] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<readonly PolarCodeRow[] | null>(null);
    const [sharing, setSharing] = useState<PolarCodeRow | null>(null);
    const [dropping, setDropping] = useState<string | null>(null);
    const [selection, setSelection] = useState(pick.NO_SELECTION);
    const root = useRef<HTMLElement>(null);
    useEffect(() => {
        setView(tree.readView(readStored(VIEW_KEY)));
        setFolded(new Set((readStored(FOLDED_KEY) ?? "").split("\n").filter(Boolean)));
    }, []);
    const change = (next: Partial<tree.TreeView>) => {
        const changed = { ...view, ...next };
        setView(changed);
        writeStored(VIEW_KEY, JSON.stringify(changed));
    };

    const all = useMemo(
        () => tree.treeGroups(rows ?? [], slot.projects, view, unread, kept?.order, current),
        [rows, slot.projects, view, unread, kept?.order, current]
    );
    const hidden = new Set(view.hidden);
    const groups = all.filter((group) => !hidden.has(group.key));
    const pinned = useMemo(() => tree.pinnedRows(rows ?? []), [rows]);
    const activity = useSessionsActivity(
        useMemo(
            () =>
                (rows ?? [])
                    .filter((row) => ["starting", "working", "waiting"].includes(row.state))
                    .map((row) => row.id),
            [rows]
        )
    );

    // A project with sessions starts open; one of chats alone starts closed, so
    // a long list of them reads nothing until somebody opens one.
    const isOpen = (group: tree.TreeGroup) =>
        group.rows.length > 0 || group.kind !== "project"
            ? !folded.has(group.key)
            : folded.has(OPENED + group.key);
    const setOpen = (which: readonly tree.TreeGroup[], open: boolean) => {
        const next = new Set(folded);
        for (const { key } of which) {
            next.delete(open ? key : OPENED + key);
            next.add(open ? OPENED + key : key);
        }
        writeStored(FOLDED_KEY, [...next].join("\n"));
        setFolded(next);
    };
    const reading = groups
        .flatMap((group) => (group.project ? [`${group.project.id}:${isOpen(group) ? 1 : 0}`] : []))
        .join(",");
    const lent = useRef(slot);
    lent.current = slot;
    useEffect(() => {
        const list = reading === "" ? [] : reading.split(",").map((each) => each.split(":"));
        for (const [id, open] of list) lent.current.show(id!, open === "1");
        lent.current.onOrder(list.map(([id]) => id!));
    }, [reading]);

    // What is on screen, top to bottom: what a stretch and the arrows walk.
    const listOf = (group: tree.TreeGroup) =>
        whole.has(group.key) || group.rows.length <= SHOWN + 1
            ? group.rows
            : group.rows.slice(0, SHOWN);
    const orderKey = [...pinned, ...groups.flatMap((group) => (isOpen(group) ? listOf(group) : []))]
        .map((row) => row.id)
        .join(",");
    const order = useMemo(() => (orderKey === "" ? [] : orderKey.split(",")), [orderKey]);
    useEffect(() => setSelection((now) => pick.keepVisible(order, now)), [order]);
    // Chats or sessions are chosen, never some of each: what can be done differs.
    useEffect(() => {
        if (slot.choosing) setSelection(pick.NO_SELECTION);
    }, [slot.choosing]);
    const choose = (next: pick.ThreadSelection) => {
        if (next.chosen.length > 0 && slot.choosing) slot.clear();
        setSelection(next);
    };
    const byId = new Map((rows ?? []).map((row) => [row.id, row]));
    const chosen = selection.chosen.flatMap((id) => byId.get(id) ?? []);

    const act = (action: "pin" | "unpin" | "archive", which: readonly PolarCodeRow[]) => {
        const ids = which.filter((row) => action !== "archive" || !row.live).map((row) => row.id);
        setSelection(pick.NO_SELECTION);
        if (ids.length < which.length) toast.show({ title: t("bench.liveStays") });
        if (ids.length === 0) return;
        void history?.act(action, ids).then((ok) => {
            if (!ok) toast.show({ title: t("bench.sessionsFailed") });
        });
    };
    /** Asks first; one still running is only for whoever may stop it. */
    const askDelete = (which: readonly PolarCodeRow[]) => {
        const allowed = which.filter((row) => canManage || !row.live);
        if (allowed.length > 0) setDeleting(allowed);
    };
    const actions: SessionActions = {
        pin: (row, on) => act(on ? "pin" : "unpin", [row]),
        markUnread: (row, on) => onUnread([row.id], on),
        share: setSharing,
        stop: (row) =>
            void history?.stop(row.id).then((ok) => {
                if (!ok) toast.show({ title: t("bench.stopFailed") });
            }),
        archive: (row) => act("archive", [row]),
        remove: (row) => askDelete([row])
    };
    /** Places a session by hand, which is also what the list is sorted by from
     *  then on. */
    const move = (row: PolarCodeRow, way: -1 | 1) => {
        const among = groups.find((group) => group.rows.some((each) => each.id === row.id));
        const next = tree.movedInOrder(
            kept?.order ?? [],
            among?.rows.map((each) => each.id) ?? [],
            row.id,
            way
        );
        if (!next) return;
        kept?.setOrder(next);
        if (view.sort !== "manual") change({ sort: "manual" });
    };
    const placing: SessionActions = { ...actions, move };
    useEffect(() => {
        if (!kept) return;
        sessionPlacer.current = (id, shown, target, after) => {
            const next = tree.placedInOrder(kept.order, shown, id, target, after);
            if (!next) return;
            kept.setOrder(next);
            if (view.sort !== "manual") change({ sort: "manual" });
        };
        return () => {
            sessionPlacer.current = null;
        };
    });

    const onKey = (event: KeyboardEvent<HTMLElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest("input:not([type=checkbox]), textarea, [role='menu'], [role='dialog']"))
            return;
        // The chats inside a project answer to their own list.
        const focused = target.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId;
        if (!focused) return;
        const result = pick.threadListKey(order, selection, focused, event.key, event);
        if (!result) return;
        event.preventDefault();
        event.stopPropagation();
        if (result.kind === "delete") {
            const row = byId.get(focused);
            askDelete(chosen.length > 0 ? chosen : row ? [row] : []);
            return;
        }
        if (result.kind === "select") choose(result.selection);
        if (!result.focus) return;
        const next = root.current?.querySelector<HTMLElement>(
            `[data-session-id="${CSS.escape(result.focus)}"] [data-session-open]`
        );
        next?.focus();
        next?.scrollIntoView?.({ block: "nearest" });
    };

    const card = (row: PolarCodeRow) => (
        <SessionCard
            key={row.id}
            row={row}
            activity={activity.get(row.id)}
            unread={unread.has(row.id)}
            current={row.id === current}
            hasTab={openTabs.has(row.id)}
            canManage={canManage}
            renaming={renaming === row.id}
            chosen={selection.chosen.includes(row.id)}
            selecting={chosen.length > 0}
            onPress={(keys, toggle) => {
                const next = pick.pressThread(order, selection, row.id, keys, toggle);
                choose(next === "open" ? { chosen: [], anchor: row.id } : next);
                return next !== "open";
            }}
            onOpen={onOpen}
            onRename={() => setRenaming(row.id)}
            onRenamed={(title) => {
                setRenaming(null);
                if (!title || title === row.title) return;
                void history?.rename(row.id, title).then((ok) => {
                    if (!ok) toast.show({ title: t("history.renameFailed") });
                });
            }}
            actions={kept && !row.pinnedAt ? placing : actions}
            compact={view.compact}
        />
    );
    const nameOf = (group: tree.TreeGroup) =>
        group.status
            ? t(`bench.status.${group.status}`)
            : group.kind === "all"
              ? t("history.codeSessions")
              : group.label || t("bench.noRepo");
    const allPinned = chosen.length > 0 && chosen.every((row) => row.pinnedAt);
    const one = deleting?.length === 1 ? deleting[0]! : null;

    return (
        <section
            ref={root}
            aria-label={t("bench.projects")}
            onKeyDown={onKey}
            className="flex flex-col pb-2"
        >
            {pinned.length > 0 || slot.pinned ? (
                <div role="group" aria-label={t("history.pinned")} className="pb-1">
                    <SideHeading>{t("history.pinned")}</SideHeading>
                    {pinned.map(card)}
                    {slot.pinned}
                </div>
            ) : null}
            <SideHeading
                actions={
                    <>
                        <TreeMenu
                            view={view}
                            agents={history ? tree.agentsOf(rows ?? []) : null}
                            machines={tree.machinesOf(rows ?? [])}
                            hidden={all.length - groups.length}
                            anyOpen={groups.some(isOpen)}
                            onView={change}
                            onOpenAll={(open) => setOpen(groups, open)}
                        />
                        <IconAction label={t("history.newProject")} onClick={slot.newProject}>
                            <FolderPlus />
                        </IconAction>
                        {canManage ? (
                            <IconAction label={t("code.newTask")} onClick={() => onNew(null)}>
                                <Plus />
                            </IconAction>
                        ) : null}
                    </>
                }
            >
                {t("bench.projects")}
            </SideHeading>
            {chosen.length > 0 ? (
                <div
                    role="toolbar"
                    aria-label={t("history.codeSessions")}
                    className="sticky top-8 z-10 mb-1 flex min-w-0 items-center gap-0.5 rounded-lg bg-muted py-0.5 ps-2 pe-0.5 ring-1 ring-inset ring-primary/40"
                >
                    <span
                        aria-live="polite"
                        className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground"
                    >
                        {t("history.selected", { count: chosen.length })}
                    </span>
                    <IconAction
                        label={t(allPinned ? "history.unpin" : "history.pin")}
                        onClick={() => act(allPinned ? "unpin" : "pin", chosen)}
                    >
                        <Pin />
                    </IconAction>
                    <IconAction label={t("history.archive")} onClick={() => act("archive", chosen)}>
                        <Archive />
                    </IconAction>
                    <IconAction label={t("history.delete")} onClick={() => askDelete(chosen)}>
                        <Trash2 />
                    </IconAction>
                    <IconAction
                        label={t("history.clearSelection")}
                        onClick={() => setSelection(pick.NO_SELECTION)}
                    >
                        <X />
                    </IconAction>
                </div>
            ) : null}
            {rows === null ? (
                <div className="space-y-1.5 px-2" aria-busy>
                    {[0, 1, 2].map((key) => (
                        <ui.Skeleton key={key} className="h-[52px] w-full rounded-lg" />
                    ))}
                </div>
            ) : groups.length === 0 ? (
                <p className="px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
                    {view.agent !== "" ||
                    view.machine !== "" ||
                    view.hideAutomated ||
                    view.hideEnded ||
                    view.hideAsleep ? (
                        <>
                            {t("bench.noMatch")}{" "}
                            <button
                                type="button"
                                onClick={() =>
                                    change({
                                        agent: "",
                                        machine: "",
                                        hideAutomated: false,
                                        hideEnded: false,
                                        hideAsleep: false
                                    })
                                }
                                className="text-foreground underline underline-offset-2 hover:no-underline"
                            >
                                {t("bench.clearFilters")}
                            </button>
                        </>
                    ) : (
                        t(history ? "code.empty" : "bench.noProjects")
                    )}
                </p>
            ) : (
                groups.map((group) => {
                    const open = isOpen(group);
                    const name = nameOf(group);
                    const target = { project: group.project, repo: group.repo, name };
                    const list = listOf(group);
                    const chats = group.project && open ? slot.chats(group.project.id) : null;
                    /** Chats are filed under a project of the person's own. */
                    const files =
                        group.kind === "project" &&
                        !group.project?.shared &&
                        (group.project !== null || group.repo !== "");
                    return (
                        <div
                            key={group.key}
                            role="group"
                            aria-label={name}
                            data-session-list
                            onDragOver={(event) => {
                                if (!files || !slot.drags(event.dataTransfer)) return;
                                event.preventDefault();
                                event.dataTransfer.dropEffect = "move";
                                setDropping(group.key);
                            }}
                            onDragLeave={(event) => {
                                if (
                                    !event.currentTarget.contains(
                                        event.relatedTarget as Node | null
                                    )
                                )
                                    setDropping((now) => (now === group.key ? null : now));
                            }}
                            onDrop={(event) => {
                                const ids = files ? slot.dragged(event.dataTransfer) : null;
                                setDropping(null);
                                if (!ids) return;
                                event.preventDefault();
                                slot.file(ids, target);
                            }}
                            className={ui.cn(
                                "rounded-lg",
                                dropping === group.key &&
                                    "bg-primary/10 ring-1 ring-inset ring-primary"
                            )}
                        >
                            {group.kind === "all" ? null : (
                                <ProjectHeading
                                    group={group}
                                    target={target}
                                    open={open}
                                    canManage={canManage}
                                    slot={slot}
                                    onToggle={() => setOpen([group], !open)}
                                    onNew={() => onNew(group.repo || null)}
                                    onHide={() => change({ hidden: [...view.hidden, group.key] })}
                                />
                            )}
                            {open ? (
                                <>
                                    {list.map(card)}
                                    {list.length < group.rows.length ? (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setWhole((now) => new Set(now).add(group.key))
                                            }
                                            className={MORE}
                                        >
                                            {t("bench.showMore", {
                                                count: group.rows.length - list.length
                                            })}
                                        </button>
                                    ) : null}
                                    {chats ??
                                        (group.rows.length === 0 ? (
                                            <p className="py-1 ps-8 pe-2 text-xs text-muted-foreground">
                                                {t("bench.projectEmpty")}
                                            </p>
                                        ) : null)}
                                </>
                            ) : null}
                        </div>
                    );
                })
            )}
            {history?.more ? (
                <button
                    type="button"
                    disabled={history.loadingMore}
                    onClick={history.loadMore}
                    className={ui.cn(MORE, "mt-1 disabled:opacity-50")}
                >
                    {t("history.more")}
                </button>
            ) : null}
            {deleting ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeleting(null))}
                    name={one ? one.title : t("history.codeSessions")}
                    requireTyping={false}
                    kind={t("code.session")}
                    title={
                        one
                            ? t("code.deleteTitle")
                            : t("bench.deleteMany", { count: deleting.length })
                    }
                    question={
                        one
                            ? t(one.live ? "code.deleteLiveQuestion" : "code.deleteQuestion", {
                                  title: one.title
                              })
                            : t("bench.deleteManyQuestion")
                    }
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        setDeleting(null);
                        setSelection(pick.NO_SELECTION);
                        void Promise.all(deleting.map((row) => history?.remove(row.id))).then(
                            (done) => {
                                if (done.some((ok) => !ok))
                                    toast.show({ title: t("code.deleteFailed") });
                            }
                        );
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

const MORE =
    "w-full rounded-lg px-2 py-1 text-start text-xs text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11";

function IconAction({
    label,
    onClick,
    children
}: {
    label: string;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            className={SIDE_ACTION}
            aria-label={label}
            title={label}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
