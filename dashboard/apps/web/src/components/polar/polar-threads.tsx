"use client";

/**
 * Polar's sidebar, laid out the way ChatGPT lays its own out: the name with
 * search and a button that puts the sidebar away; "New chat"; Pinned (only
 * when something is pinned); Projects, folders of chats whose instructions
 * reach the model; and Recents under a header that folds (remembered), grouped
 * by when each chat was last touched. A row is its title; hovering, focusing or
 * opening it draws the pill with its pin and its "..." menu: Rename, Pin,
 * Share, Archive, Delete, Move to project. A right-click (a long press on a
 * touch screen) opens the same menu where the pointer is.
 *
 * Chats are chosen as in a file explorer (`thread-selection`): Ctrl/Cmd and
 * Shift with a press, the boxes, Ctrl+A, the arrows. With some chosen, a bar
 * acts on all of them in one request, and a drag carries them onto a project.
 *
 * Used twice - as the /polar page's sidebar (and its drawer on a phone), and as
 * the side panel's history view - so the two never drift apart. The state and
 * the actions are `usePolarSidebar`'s.
 */

import { KnowledgeAttach } from "./knowledge/attach";
import { readPoll } from "@/lib/poll-fetch";
import { SIDE_ACTION, SideHeading } from "@/components/polar/workbench/side";
import type { ProjectRef, ProjectSlot } from "@/components/polar/workbench/project-heading";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentType,
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode
} from "react";
import {
    FileCode,
    FileDown,
    FileImage,
    FileSpreadsheet,
    FileText,
    FileJson,
    Archive,
    ArchiveRestore,
    ChevronDown,
    ChevronRight,
    Folder,
    FolderInput,
    FolderMinus,
    FolderOpen,
    FolderPlus,
    Link2,
    Loader2,
    MessageSquare,
    MoreHorizontal,
    Pencil,
    Pin,
    Plus,
    PinOff,
    Search,
    Share2,
    SquareCheck,
    SquarePen,
    GitPullRequest,
    Trash2,
    Copy,
    ExternalLink,
    FileSearch,
    LayoutGrid,
    ListFilter,
    CalendarClock,
    Globe,
    Globe,
    Users,
    X
} from "lucide-react";
import {
    AsyncSelect,
    type AsyncLoad,
    Button,
    Checkbox,
    cn,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    useToast,
    DropdownMenuTrigger,
    Input,
    keepFocusOnClose,
    Textarea,
    useDeferredFocus
} from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { projectList, type PolarSidebar } from "@/components/polar/use-polar-sidebar";
import type { PolarRunMarks } from "@/components/polar/polar-runs";
import type { PolarRunView } from "@/lib/polar/runs";
import * as polarShared from "@/lib/polar/shared";
import {
    PolarShareDialog,
    SharedLinksDialog,
    SharedWithYou
} from "@/components/polar/polar-sharing";
import type { PolarProjectRow, PolarThreadRow } from "@/lib/polar/shared";
import type { PolarCodeHistory } from "@/components/polar/polar-code";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { SessionSearchHit } from "@/lib/agents/session-search";
import { filterCodeRows } from "@/lib/polar/code-history";
import dynamic from "next/dynamic";
import {
    actedOn,
    keepVisible,
    NO_SELECTION,
    pressThread,
    threadListKey,
    type SelectKeys,
    type ThreadSelection
} from "@/components/polar/thread-selection";

/** Loaded when a project is shared, not with every sidebar. */
const ShareDialog = dynamic(
    () => import("@/components/access/share-dialog").then((module) => module.ShareDialog),
    { ssr: false }
);

/** The Code sessions listed beside the chats, for somebody who can open Agents. */
export interface PolarThreadsCode {
    readonly history: PolarCodeHistory;
    /** The session on screen, or null when Code is not. */
    readonly activeId: string | null;
    readonly onOpen: (id: string) => void;
    /** Whether a session can be renamed here: that needs the right to manage
     *  Agents, since the new name shows there too. */
    readonly canRename: boolean;
}

export type ThreadRow = PolarThreadRow;

const RECENTS_KEY = "polar.recents";

function readFolded(): boolean {
    try {
        return window.localStorage.getItem(RECENTS_KEY) === "folded";
    } catch {
        return false;
    }
}

function writeFolded(folded: boolean): void {
    try {
        window.localStorage.setItem(RECENTS_KEY, folded ? "folded" : "open");
    } catch {
        // Not remembered.
    }
}

/** What a row's menu does, shared by every section. */
type RowActions = {
    projects: PolarProjectRow[];
    onOpen: (row: PolarThreadRow) => void;
    onRename: (row: PolarThreadRow, title: string) => void;
    onPin: (row: PolarThreadRow, pinned: boolean) => void;
    onShare: (row: PolarThreadRow) => void;
    onArchive: (row: PolarThreadRow) => void;
    onDelete: (row: PolarThreadRow) => void;
    onMove: (row: PolarThreadRow, projectId: string | null) => void;
    onMoveToNew: (row: PolarThreadRow) => void;
};

export function PolarThreads({
    sidebar,
    activeId,
    runs = {},
    onOpen,
    onNew,
    hide,
    code,
    newLabel,
    codeReview = false,
    searchesCode = Boolean(code),
    bench = null
}: {
    sidebar: PolarSidebar;
    activeId: string;
    /** The chats answering, waiting for an approval, or finished unseen. */
    runs?: PolarRunMarks;
    onOpen: (id: string) => void;
    /** A new chat, filed under the project when one is given. */
    onNew: (projectId: string | null) => void;
    /** The button beside the search that puts the list away. */
    hide: { label: string; icon: ComponentType<{ className?: string }>; onClick: () => void };
    /** The person's Code sessions, when Code is open to them. */
    code?: PolarThreadsCode | null;
    /** The first row's words, when it starts something other than a chat. */
    newLabel?: string;
    /** Whether the Code review section is open to them (`agents.read`). */
    codeReview?: boolean;
    /** Whether the search looks through Code sessions too. */
    searchesCode?: boolean;
    /** Set in the workbench: what goes over the chats, and the buttons beside
     *  the title. Its rail has the links the list has elsewhere. */
    bench?: {
        /** The projects, which draw the chats this list lends them. */
        projects: (slot: ProjectSlot) => ReactNode;
        /** Whether a project can be about a repository. */
        repos: boolean;
        steps: ReactNode;
    } | null;
}) {
    const t = useTranslations("polar");
    const inCodeReview = usePathname()?.startsWith("/polar/code-review") ?? false;
    const [deleting, setDeleting] = useState<PolarThreadRow | null>(null);
    const [sharing, setSharing] = useState<PolarThreadRow | null>(null);
    const [searching, setSearching] = useState(false);
    const [managingShares, setManagingShares] = useState(false);
    /** The project dialog: a new one (optionally for a chat to move into it),
     *  or an existing one to edit. */
    const [projectForm, setProjectForm] = useState<{
        project: PolarProjectRow | null;
        moving: PolarThreadRow | null;
        /** What a new one starts as: a repository with no project yet. */
        start?: { name: string; repo: string };
    } | null>(null);
    const [deletingProject, setDeletingProject] = useState<PolarProjectRow | null>(null);
    const [sharingProject, setSharingProject] = useState<PolarProjectRow | null>(null);
    const [folded, setFolded] = useState(false);
    useEffect(() => setFolded(readFolded()), []);
    const [selection, setSelection] = useState<ThreadSelection>(NO_SELECTION);
    /** Counts the presses on empty list space: the Code sessions let their own
     *  selection go on each, as the chats do. */
    const [emptyPresses, setEmptyPresses] = useState(0);
    const [deletingMany, setDeletingMany] = useState<string[] | null>(null);
    const [dropProject, setDropProject] = useState<string | null>(null);
    /** The projects as the workbench's tree draws them. */
    const [treeOrder, setTreeOrder] = useState<readonly string[]>([]);
    // A drag only where there is a mouse: on a touch screen a long press is
    // the row's menu, and a drag starting under it would take its place.
    const [finePointer, setFinePointer] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.("(pointer: fine)");
        if (!query) return;
        setFinePointer(query.matches);
        const change = () => setFinePointer(query.matches);
        query.addEventListener?.("change", change);
        return () => query.removeEventListener?.("change", change);
    }, []);
    const list = useRef<HTMLDivElement>(null);
    const HideIcon = hide.icon;
    const { rows, projects } = sidebar;
    const sections = polarShared.threadSections(rows ?? []);
    const recentGroups = polarShared.groupThreads(sections.recents);
    /** The chats as the list draws them, top to bottom: what a stretch and the
     *  arrows walk. A closed project or folded Recents is not on screen. */
    const orderKey = [
        ...sections.pinned.map((row) => row.id),
        ...(bench ? treeOrder : (projects ?? []).map((project) => project.id)).flatMap((id) =>
            sidebar.openProjects.has(id)
                ? (sections.projects.get(id) ?? []).map((row) => row.id)
                : []
        ),
        ...(folded && !bench
            ? []
            : recentGroups.flatMap((group) => group.rows.map((row) => row.id)))
    ].join(",");
    const order = useMemo(
        () => [...new Set(orderKey === "" ? [] : orderKey.split(","))],
        [orderKey]
    );
    useEffect(() => setSelection((current) => keepVisible(order, current)), [order]);
    const chosen = selection.chosen;
    const byId = new Map((rows ?? []).map((row) => [row.id, row]));

    const runBulk = (action: polarShared.PolarBulkAction) => {
        setSelection(NO_SELECTION);
        void sidebar.bulk(action);
    };
    const moveMany = (ids: string[], projectId: string | null) => {
        const moving = ids.filter((id) => byId.get(id)?.projectId !== projectId);
        if (moving.length > 0) runBulk({ action: "move", ids: moving, projectId });
    };
    const selectionActions = (ids: string[]): SelectionActions => ({
        projects: (projects ?? []).filter((project) => !project.shared),
        filed: ids.some((id) => (byId.get(id)?.projectId ?? null) !== null),
        exportHref: `/api/polar/export?ids=${ids.join(",")}`,
        onMove: (projectId) => moveMany(ids, projectId),
        onArchive: () => runBulk({ action: "archive", ids }),
        onDelete: () => setDeletingMany(ids),
        onClear: () => setSelection(NO_SELECTION)
    });
    const chosenActions = selectionActions([...chosen]);

    /** Focuses a row's own button, scrolling it into view. */
    const focusRow = (id: string) => {
        const target = list.current?.querySelector<HTMLElement>(
            `[data-thread-id="${CSS.escape(id)}"] [data-thread-open]`
        );
        target?.focus();
        target?.scrollIntoView?.({ block: "nearest" });
    };

    /** The keys the list hears: Ctrl+A, Escape, the arrows, Delete. A key typed
     *  into a field (renaming) or a menu is left alone. */
    const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea, [role='menu'], [role='dialog']")) return;
        const focused = target.closest<HTMLElement>("[data-thread-id]")?.dataset.threadId ?? null;
        const result = threadListKey(order, selection, focused, event.key, event);
        if (!result) return;
        event.preventDefault();
        if (result.kind === "delete") {
            if (chosen.length > 0) setDeletingMany([...chosen]);
            else if (focused) {
                const row = byId.get(focused);
                if (row) setDeleting(row);
            }
            return;
        }
        if (result.kind === "select") setSelection(result.selection);
        const focus = result.focus;
        if (focus) focusRow(focus);
    };

    const actions: RowActions = {
        // A chat is filed only under a project of the person's own.
        projects: (projects ?? []).filter((project) => !project.shared),
        onOpen: (row) => onOpen(row.id),
        onRename: (row, title) => void sidebar.rename(row.id, title),
        onPin: (row, pinned) => void sidebar.setPinned(row.id, pinned),
        onShare: setSharing,
        onArchive: (row) => void sidebar.setArchived(row.id, true),
        onDelete: setDeleting,
        onMove: (row, projectId) => void sidebar.move(row.id, projectId),
        onMoveToNew: (row) => setProjectForm({ project: null, moving: row })
    };
    const item = (row: PolarThreadRow) => {
        const many = actedOn(selection, row.id);
        return (
            <ThreadItem
                key={row.id}
                row={row}
                active={row.id === activeId}
                run={runs[row.id] ?? null}
                actions={actions}
                selection={selectionActions(many)}
                pick={{
                    chosen: chosen.includes(row.id),
                    selecting: chosen.length > 0,
                    many: many.length,
                    draggable: finePointer,
                    dragged: () => many,
                    press: (keys, toggle) => {
                        const next = pressThread(order, selection, row.id, keys, toggle);
                        if (next !== "open") {
                            setSelection(next);
                            return;
                        }
                        // A plain press opens the chat and lets the selection
                        // go; it is where the next Shift press stretches from.
                        setSelection({ chosen: [], anchor: row.id });
                        onOpen(row.id);
                    }
                }}
            />
        );
    };

    /** The project a group is, made the moment something is filed in it. */
    const projectOf = async (ref: ProjectRef): Promise<string | null> =>
        ref.project?.id ??
        (await sidebar.createProject({ name: ref.name, instructions: "", repo: ref.repo }))?.id ??
        null;
    const slot: ProjectSlot = {
        projects: projects ?? NO_PROJECTS,
        pinned:
            sections.pinned.length > 0 ? (
                <>
                    {sections.pinned.map(item)}
                    <MoreButton sidebar={sidebar} list="pinned" />
                </>
            ) : null,
        chats: (id) => {
            const filed = sections.projects.get(id) ?? [];
            return filed.length > 0 ? (
                <>
                    {filed.map(item)}
                    <MoreButton sidebar={sidebar} list={projectList(id)} />
                </>
            ) : null;
        },
        show: (id, open) => {
            if (sidebar.openProjects.has(id) !== open) sidebar.toggleProject(id);
        },
        onOrder: (ids) => setTreeOrder((now) => (now.join(",") === ids.join(",") ? now : ids)),
        choosing: chosen.length > 0,
        clear: () => setSelection(NO_SELECTION),
        newChat: (ref) =>
            void projectOf(ref).then((id) => {
                if (id) onNew(id);
            }),
        newProject: () => setProjectForm({ project: null, moving: null }),
        edit: (ref) =>
            setProjectForm({
                project: ref.project,
                moving: null,
                start: { name: ref.name, repo: ref.repo }
            }),
        share: setSharingProject,
        copy: (project) =>
            void sidebar.createProject({
                name: project.name,
                instructions: project.instructions
            }),
        remove: setDeletingProject,
        drags: (data) => data.types.includes(DRAG_TYPE),
        dragged: (data) => draggedThreads(data.getData(DRAG_TYPE)),
        file: (ids, ref) =>
            void projectOf(ref).then((id) => {
                if (id) moveMany(ids, id);
            })
    };

    return (
        <nav
            aria-label={t("history.title")}
            className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col",
                // On the workbench's frame the usual hover would be darker than it.
                bench && "[--card-hover:var(--option-hover)]"
            )}
        >
            {bench ? (
                <>
                    <div className="flex h-9 shrink-0 items-center gap-1.5 px-2 [@media(pointer:coarse)]:h-12">
                        <span className="min-w-0 truncate ps-1 text-[0.8125rem] font-semibold text-foreground">
                            {t("page.title")}
                        </span>
                        <button
                            type="button"
                            className={SIDE_ACTION}
                            aria-label={hide.label}
                            title={hide.label}
                            onClick={hide.onClick}
                        >
                            <HideIcon />
                        </button>
                        <span className="flex-1" />
                        {bench.steps}
                    </div>
                    <div className="shrink-0 px-2 pb-2 pt-1">
                        <button
                            type="button"
                            onClick={() => setSearching(true)}
                            className="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.06] px-2.5 text-start text-[0.8125rem] text-muted-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
                        >
                            <Search className="size-4 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate">{t("bench.search")}</span>
                        </button>
                    </div>
                </>
            ) : (
                <div className="flex h-11 shrink-0 items-center gap-1 ps-4 pe-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                        {t("page.title")}
                    </span>
                    <IconButton label={t("history.search")} onClick={() => setSearching(true)}>
                        <Search className="size-4" />
                    </IconButton>
                    <IconButton label={hide.label} onClick={hide.onClick}>
                        <HideIcon className="size-4" />
                    </IconButton>
                </div>
            )}
            {chosen.length > 0 ? (
                <SelectionBar count={chosen.length} actions={chosenActions} />
            ) : null}
            <div
                ref={list}
                onKeyDown={onListKey}
                onMouseDown={(event) => {
                    if (!pressedEmptySpace(event)) return;
                    setSelection(NO_SELECTION);
                    setEmptyPresses((count) => count + 1);
                }}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2"
            >
                {bench ? null : (
                    <NavRow icon={SquarePen} onClick={() => onNew(null)}>
                        {newLabel ?? t("actions.new")}
                    </NavRow>
                )}
                {codeReview && !bench ? (
                    <Link
                        href="/polar/code-review"
                        prefetch={false}
                        aria-current={inCodeReview ? "page" : undefined}
                        className="aria-[current=page]:bg-card-hover aria-[current=page]:text-foreground flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <GitPullRequest className="size-4 shrink-0 text-foreground-subtle" />
                        <span className="min-w-0 truncate">{t("codeReview.nav")}</span>
                    </Link>
                ) : null}
                {bench ? (
                    <>
                        {bench.projects(slot)}
                        <div className="mb-1 mt-2 border-t border-border-strong" />
                        <SideHeading
                            actions={
                                <>
                                    <button
                                        type="button"
                                        className={SIDE_ACTION}
                                        aria-label={t("sharing.links")}
                                        title={t("sharing.links")}
                                        onClick={() => setManagingShares(true)}
                                    >
                                        <Link2 />
                                    </button>
                                    <button
                                        type="button"
                                        className={SIDE_ACTION}
                                        aria-label={t("actions.new")}
                                        title={t("actions.new")}
                                        onClick={() => onNew(null)}
                                    >
                                        <Plus />
                                    </button>
                                </>
                            }
                        >
                            {t("bench.chats")}
                        </SideHeading>
                    </>
                ) : (
                    <NavRow icon={Link2} onClick={() => setManagingShares(true)}>
                        {t("sharing.links")}
                    </NavRow>
                )}
                {rows === null ? (
                    <ListSkeleton />
                ) : (
                    <>
                        {bench ? null : (
                            <>
                                {sections.pinned.length > 0 ? (
                                    <Section id="polar-pinned" label={t("history.pinned")}>
                                        {sections.pinned.map(item)}
                                        <MoreButton sidebar={sidebar} list="pinned" />
                                    </Section>
                                ) : null}
                                <Section id="polar-projects" label={t("history.projects")}>
                                    <NavRow
                                        icon={FolderPlus}
                                        onClick={() =>
                                            setProjectForm({ project: null, moving: null })
                                        }
                                    >
                                        {t("history.newProject")}
                                    </NavRow>
                                    {(projects ?? []).map((project) => (
                                        <ProjectItem
                                            key={project.id}
                                            project={project}
                                            open={sidebar.openProjects.has(project.id)}
                                            onToggle={() => sidebar.toggleProject(project.id)}
                                            onNew={() => onNew(project.id)}
                                            onEdit={() => setProjectForm({ project, moving: null })}
                                            onDelete={() => setDeletingProject(project)}
                                            onShare={() => setSharingProject(project)}
                                            dropping={dropProject === project.id}
                                            onDragTarget={(on) =>
                                                setDropProject((current) =>
                                                    on
                                                        ? project.id
                                                        : current === project.id
                                                          ? null
                                                          : current
                                                )
                                            }
                                            onDropThreads={(ids) => {
                                                setDropProject(null);
                                                moveMany(ids, project.id);
                                            }}
                                            onCopy={() =>
                                                void sidebar.createProject({
                                                    name: project.name,
                                                    instructions: project.instructions
                                                })
                                            }
                                        >
                                            {(sections.projects.get(project.id) ?? []).length >
                                            0 ? (
                                                <>
                                                    {(sections.projects.get(project.id) ?? []).map(
                                                        item
                                                    )}
                                                    <MoreButton
                                                        sidebar={sidebar}
                                                        list={projectList(project.id)}
                                                    />
                                                </>
                                            ) : (
                                                <p className="py-1.5 ps-9 pe-2 text-xs text-muted-foreground">
                                                    {t("history.projectEmpty")}
                                                </p>
                                            )}
                                        </ProjectItem>
                                    ))}
                                </Section>
                            </>
                        )}
                        {/* The chats are the same in Chat and in Code; the
                            Code side adds its sessions as one more section. */}
                        {code ? (
                            <CodeList code={code} query="" emptyPresses={emptyPresses} />
                        ) : null}
                        <SharedWithYou rowClass={SHARED_ROW} />
                        <div className={bench ? undefined : "pt-4"}>
                            <button
                                type="button"
                                hidden={bench !== null}
                                aria-expanded={!folded}
                                aria-controls="polar-recents"
                                onClick={() => {
                                    setFolded(!folded);
                                    writeFolded(!folded);
                                }}
                                className={cn(
                                    !bench && "flex",
                                    "w-full items-center gap-1 rounded-md px-2 pb-1 text-start hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    HEADING
                                )}
                            >
                                <span className="truncate">{t("history.recents")}</span>
                                {folded ? (
                                    <ChevronRight className="size-3.5 shrink-0" />
                                ) : (
                                    <ChevronDown className="size-3.5 shrink-0" />
                                )}
                            </button>
                            {folded && !bench ? null : (
                                <div id="polar-recents">
                                    {sections.recents.length === 0 ? (
                                        <p className="px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
                                            {t("history.empty")}
                                        </p>
                                    ) : (
                                        recentGroups.map(({ group, rows: list }) => (
                                            <div
                                                key={group}
                                                role="group"
                                                aria-labelledby={`polar-group-${group}`}
                                            >
                                                <p
                                                    id={`polar-group-${group}`}
                                                    className="px-2 pb-1 pt-2 text-[0.6875rem] text-foreground-subtle"
                                                >
                                                    {t(`history.groups.${group}`)}
                                                </p>
                                                {list.map(item)}
                                            </div>
                                        ))
                                    )}
                                    <MoreButton sidebar={sidebar} list="recent" />
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
            {searching ? (
                <SearchDialog
                    sidebar={sidebar}
                    codeSearch={searchesCode}
                    onClose={() => setSearching(false)}
                    onOpen={(row) => {
                        sidebar.know(row);
                        setSearching(false);
                        onOpen(row.id);
                    }}
                />
            ) : null}
            {sharing ? <PolarShareDialog row={sharing} onClose={() => setSharing(null)} /> : null}
            {managingShares ? (
                <SharedLinksDialog
                    onClose={() => setManagingShares(false)}
                    onOpen={(id) => {
                        setManagingShares(false);
                        onOpen(id);
                    }}
                />
            ) : null}
            {sharingProject ? (
                <ShareDialog
                    open
                    onOpenChange={(open) => {
                        if (!open) setSharingProject(null);
                    }}
                    subject="polar.project"
                    subjectId={sharingProject.id}
                    name={sharingProject.name}
                />
            ) : null}
            {projectForm ? (
                <ProjectDialog
                    project={projectForm.project}
                    start={projectForm.start}
                    repos={bench?.repos ?? false}
                    onClose={() => setProjectForm(null)}
                    onSave={async (input) => {
                        if (projectForm.project) {
                            return sidebar.updateProject(projectForm.project.id, input);
                        }
                        const made = await sidebar.createProject(input);
                        if (made && projectForm.moving)
                            void sidebar.move(projectForm.moving.id, made.id);
                        return made !== null;
                    }}
                />
            ) : null}
            {deleting ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeleting(null))}
                    name={deleting.title}
                    requireTyping={false}
                    kind={t("history.kind")}
                    title={t("history.deleteTitle")}
                    question={t("history.deleteQuestion", { title: deleting.title })}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        void sidebar.remove(deleting.id);
                        setDeleting(null);
                    }}
                />
            ) : null}
            {deletingMany ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeletingMany(null))}
                    name={t("history.bulkKind")}
                    requireTyping={false}
                    kind={t("history.bulkKind")}
                    title={t("history.bulkDeleteTitle", { count: deletingMany.length })}
                    question={t("history.bulkDeleteQuestion", { count: deletingMany.length })}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        runBulk({ action: "delete", ids: deletingMany });
                        setDeletingMany(null);
                    }}
                />
            ) : null}
            {deletingProject ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeletingProject(null))}
                    name={deletingProject.name}
                    requireTyping={false}
                    kind={t("history.projectKind")}
                    title={t("history.projectDeleteTitle")}
                    question={t("history.projectDeleteQuestion", { name: deletingProject.name })}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        void sidebar.deleteProject(deletingProject.id);
                        setDeletingProject(null);
                    }}
                />
            ) : null}
        </nav>
    );
}

function IconButton({
    label,
    onClick,
    children
}: {
    label: string;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            onClick={onClick}
        >
            {children}
        </Button>
    );
}

/** A "shared with you" row: drawn like a chat's own row. */
const SHARED_ROW =
    "flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function NavRow({
    icon: Icon,
    onClick,
    children
}: {
    icon: ComponentType<{ className?: string }>;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            <Icon className="size-4 shrink-0 text-foreground-subtle" />
            <span className="min-w-0 truncate">{children}</span>
        </button>
    );
}

function Section({
    id,
    label,
    action,
    children
}: {
    id: string;
    label: string;
    /** A link beside the heading, such as the Code board. */
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div role="group" aria-labelledby={id} className="pt-4">
            <div className="flex min-w-0 items-center gap-2 px-2 pb-1">
                <p id={id} className={cn("min-w-0 flex-1 truncate", HEADING)}>
                    {label}
                </p>
                {action}
            </div>
            {children}
        </div>
    );
}

/** Whether a press landed on the list's empty space - not on a row, a control,
 *  a menu or the selection bar - so it lets the selection go, as Drive's does.
 *  Only a plain left press: with Ctrl, Cmd or Shift it keeps what is chosen. */
function pressedEmptySpace(event: MouseEvent<HTMLElement>): boolean {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const target = event.target as HTMLElement;
    return !target.closest(
        "button, a, input, textarea, label, [role='menu'], [role='dialog'], [role='toolbar'], [data-thread-id], [data-code-id]"
    );
}

/** A Shift press on a row stretches the selection; without this the browser
 *  would also highlight the text between the two presses. */
function holdShiftPress(event: MouseEvent<HTMLElement>): void {
    if (event.shiftKey) event.preventDefault();
}

/** Rows still on their way, in the shape they will take. */
function ListSkeleton() {
    return (
        <div className="space-y-2 p-2">
            {[0, 1, 2].map((key) => (
                <div key={key} className="h-6 rounded bg-muted motion-safe:animate-pulse" />
            ))}
        </div>
    );
}

/** The person's Code sessions, drawn the way the chats are: grouped by day,
 *  each row with the same menu, and Delete behind the same dialog. */
function CodeList({
    code,
    query,
    emptyPresses
}: {
    code: PolarThreadsCode;
    query: string;
    /** Changes on every press on the list's empty space, which lets the
     *  selection go. */
    emptyPresses: number;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [deleting, setDeleting] = useState<PolarCodeRow | null>(null);
    const [sharing, setSharing] = useState<PolarCodeRow | null>(null);
    /** Chosen the way the chats are (`thread-selection`): Ctrl/Cmd and Shift
     *  with a press, the boxes, Ctrl+A, the arrows. */
    const [selection, setSelection] = useState<ThreadSelection>(NO_SELECTION);
    const [deletingChosen, setDeletingChosen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const { rows, more, loadingMore, loadMore } = code.history;
    const shown = rows === null ? [] : filterCodeRows(rows, query);
    const groups = polarShared.groupThreads(
        shown.map((row) => ({ ...row, updatedAt: row.createdAt }))
    );
    /** The sessions as the list draws them, top to bottom: what a stretch and
     *  the arrows walk. */
    const orderKey = groups.flatMap((group) => group.rows.map((row) => row.id)).join(",");
    const order = useMemo(() => (orderKey === "" ? [] : orderKey.split(",")), [orderKey]);
    // A session that left the list (removed elsewhere, or a page reloaded) is
    // no longer chosen.
    useEffect(() => setSelection((current) => keepVisible(order, current)), [order]);
    useEffect(() => {
        if (emptyPresses > 0) setSelection(NO_SELECTION);
    }, [emptyPresses]);
    if (rows === null) return <ListSkeleton />;
    const picked = selection.chosen.filter((id) => order.includes(id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    // A live one is stopped first, and the dialog says so. Stopping takes
    // manage access, so without it a live one is left out.
    const removable = picked.filter(
        (id) => byId.has(id) && (code.canRename || byId.get(id)?.live !== true)
    );
    const stopsLive = removable.some((id) => byId.get(id)?.live === true);
    const keptLive = picked.length - removable.length;
    const deleteLabel =
        removable.length === 0
            ? t("code.bulkDeleteKeepsLive", { count: keptLive })
            : stopsLive
              ? t("code.deleteLive")
              : t("history.delete");
    const removeChosen = () => {
        const ids = removable;
        setDeletingChosen(false);
        setSelection(NO_SELECTION);
        void Promise.all(ids.map((id) => code.history.remove(id))).then((answers) => {
            if (answers.some((ok) => !ok)) toast.show({ title: t("code.deleteFailed") });
        });
    };
    const press = (id: string, keys: SelectKeys, toggle: boolean) => {
        const next = pressThread(order, selection, id, keys, toggle);
        if (next !== "open") {
            setSelection(next);
            return;
        }
        // A plain press opens the session and lets the selection go; it is
        // where the next Shift press stretches from.
        setSelection({ chosen: [], anchor: id });
        code.onOpen(id);
    };
    /** The same keys the chats hear. Kept here, never passed on: the chats'
     *  handler would read them as keys on a chat. */
    const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea, [role='menu'], [role='dialog']")) return;
        event.stopPropagation();
        const focused = target.closest<HTMLElement>("[data-code-id]")?.dataset.codeId ?? null;
        const result = threadListKey(order, selection, focused, event.key, event);
        if (!result) return;
        event.preventDefault();
        if (result.kind === "delete") {
            if (picked.length > 0) {
                if (removable.length > 0) setDeletingChosen(true);
            } else {
                const row = focused ? byId.get(focused) : undefined;
                if (row && (code.canRename || !row.live)) setDeleting(row);
            }
            return;
        }
        if (result.kind === "select") setSelection(result.selection);
        if (result.focus) {
            const button = box.current?.querySelector<HTMLElement>(
                `[data-code-id="${CSS.escape(result.focus)}"] [data-code-open]`
            );
            button?.focus();
            button?.scrollIntoView?.({ block: "nearest" });
        }
    };
    const narrowed = query.trim() !== "";
    const rename = (row: PolarCodeRow, title: string) =>
        void code.history.rename(row.id, title).then((ok) => {
            if (!ok) toast.show({ title: t("history.renameFailed") });
        });
    return (
        <Section
            id="polar-code"
            label={t("history.codeSessions")}
            action={
                <span className="flex shrink-0 items-center gap-2">
                    <Link
                        href="/polar/sessions"
                        prefetch={false}
                        title={t("sessionLifecycle.sessions.linkHint")}
                        className="flex shrink-0 items-center gap-1 rounded text-[0.6875rem] text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <ListFilter className="size-3.5" aria-hidden />
                        {t("sessionLifecycle.sessions.short")}
                    </Link>
                    <Link
                        href="/polar/scheduled"
                        prefetch={false}
                        aria-label={t("sessionLifecycle.scheduled.title")}
                        title={t("sessionLifecycle.scheduled.title")}
                        className="flex shrink-0 items-center rounded text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <CalendarClock className="size-3.5" aria-hidden />
                    </Link>
                    <Link
                        href="/polar/sites"
                        prefetch={false}
                        aria-label={t("sites.title")}
                        title={t("sites.title")}
                        className="flex shrink-0 items-center rounded text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <Globe className="size-3.5" aria-hidden />
                    </Link>
                    <Link
                        href="/polar/sites"
                        prefetch={false}
                        aria-label={t("sites.title")}
                        title={t("sites.title")}
                        className="flex shrink-0 items-center rounded text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <Globe className="size-3.5" aria-hidden />
                    </Link>
                    <Link
                        href="/polar/reviews"
                        prefetch={false}
                        aria-label={t("reviews.title")}
                        title={t("reviews.title")}
                        className="flex shrink-0 items-center rounded text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <FileSearch className="size-3.5" aria-hidden />
                    </Link>
                    <Link
                        href="/polar/board"
                        prefetch={false}
                        className="flex shrink-0 items-center gap-1 rounded text-[0.6875rem] text-foreground-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring relative [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-1 [@media(pointer:coarse)]:before:-inset-y-3.5 [@media(pointer:coarse)]:before:content-['']"
                    >
                        <LayoutGrid className="size-3.5" aria-hidden />
                        {t("history.openBoard")}
                    </Link>
                </span>
            }
        >
            <div ref={box} onKeyDown={onKey}>
                {picked.length > 0 ? (
                    <div
                        role="toolbar"
                        aria-label={t("history.selectionActions")}
                        className="mx-2 mb-1 flex min-w-0 shrink-0 items-center gap-0.5 rounded-md bg-primary/10 py-0.5 ps-2 pe-0.5"
                    >
                        <span
                            className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground"
                            aria-live="polite"
                        >
                            {t("history.selected", { count: picked.length })}
                        </span>
                        <button
                            type="button"
                            onClick={() => setDeletingChosen(true)}
                            disabled={removable.length === 0}
                            aria-label={deleteLabel}
                            title={deleteLabel}
                            className={cn(BAR_ACTION, "disabled:opacity-50")}
                        >
                            <Trash2 className="size-4" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setSelection(NO_SELECTION)}
                            aria-label={t("history.clearSelection")}
                            title={t("history.clearSelection")}
                            className={BAR_ACTION}
                        >
                            <X className="size-4" />
                        </button>
                    </div>
                ) : null}
                {shown.length === 0 ? (
                    <p className="px-2 py-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
                        {narrowed ? t("history.searchEmpty") : t("code.empty")}
                    </p>
                ) : (
                    groups.map(({ group, rows: list }) => (
                        <div key={group} role="group" aria-labelledby={`polar-code-group-${group}`}>
                            <p
                                id={`polar-code-group-${group}`}
                                className="px-2 pb-1 pt-2 text-[0.6875rem] text-foreground-subtle"
                            >
                                {t(`history.groups.${group}`)}
                            </p>
                            {list.map((row) => (
                                <CodeItem
                                    key={row.id}
                                    row={row}
                                    active={row.id === code.activeId}
                                    canRename={code.canRename}
                                    onOpen={() => code.onOpen(row.id)}
                                    onRename={(title) => rename(row, title)}
                                    onDelete={() => setDeleting(row)}
                                    onShare={() => setSharing(row)}
                                    chosen={picked.includes(row.id)}
                                    selecting={picked.length > 0}
                                    onPress={(keys, toggle) => press(row.id, keys, toggle)}
                                />
                            ))}
                        </div>
                    ))
                )}
            </div>
            {more ? (
                <button
                    type="button"
                    onClick={loadMore}
                    disabled={loadingMore}
                    className="mt-1 w-full rounded-md px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground hover:bg-card-hover hover:text-foreground disabled:opacity-50"
                >
                    {t("history.more")}
                </button>
            ) : null}
            {deleting ? (
                <ConfirmDeleteDialog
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
                        const id = deleting.id;
                        setDeleting(null);
                        void code.history.remove(id).then((ok) => {
                            if (!ok) toast.show({ title: t("code.deleteFailed") });
                        });
                    }}
                />
            ) : null}
            {deletingChosen ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setDeletingChosen(false))}
                    name={t("code.bulkDeleteTitle", { count: removable.length })}
                    requireTyping={false}
                    kind={t("code.session")}
                    title={t("code.bulkDeleteTitle", { count: removable.length })}
                    question={[
                        t("code.bulkDeleteQuestion", { count: removable.length }),
                        stopsLive ? t("code.bulkDeleteStopsLive") : null,
                        keptLive > 0 ? t("code.bulkDeleteKeepsLive", { count: keptLive }) : null
                    ]
                        .filter(Boolean)
                        .join(" ")}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={removeChosen}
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
        </Section>
    );
}

/** One Code session, in a chat's row: the same shape, the same "..." menu and
 *  right-click menu, the same rename in place. A session still running cannot
 *  be deleted, and its menu says why. */
function CodeItem({
    row,
    active,
    canRename,
    onOpen,
    onRename,
    onDelete,
    onShare,
    chosen,
    selecting,
    onPress
}: {
    row: PolarCodeRow;
    active: boolean;
    canRename: boolean;
    onOpen: () => void;
    onRename: (title: string) => void;
    onDelete: () => void;
    onShare: () => void;
    /** Picked with its box. */
    chosen: boolean;
    /** Something is picked, so every box stays on screen. */
    selecting: boolean;
    /** A press on the row (`toggle` for its box or the menu's Select). */
    onPress: (keys: SelectKeys, toggle: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(row.title);
    const chose = useRef(false);
    const field = useDeferredFocus<HTMLInputElement>(renaming);
    const take = (action: () => void) => () => {
        chose.current = true;
        action();
    };
    const closeFocus = (event: Event) => {
        if (chose.current) keepFocusOnClose(event);
        chose.current = false;
    };
    const finish = (save: boolean) => {
        setRenaming(false);
        if (!save) return;
        const title = draft.trim().replace(/\s+/g, " ").slice(0, CODE_TITLE_MAX);
        if (title !== "" && title !== row.title) onRename(title);
    };
    const items = ({ Item, Separator }: MenuParts) => (
        <>
            <Item onSelect={onOpen}>
                <MessageSquare />
                {t("history.open")}
            </Item>
            <Item asChild>
                <a
                    href={`/polar?session=${encodeURIComponent(row.id)}`}
                    target="_blank"
                    rel="noopener"
                >
                    <ExternalLink />
                    {t("history.openNewTab")}
                </a>
            </Item>
            <Item onSelect={() => onPress({ ctrlKey: true }, true)}>
                <SquareCheck />
                {chosen ? t("history.clearSelection") : t("code.select")}
            </Item>
            <Item onSelect={take(onShare)}>
                <Share2 />
                {t("history.share")}
            </Item>
            {canRename ? (
                <>
                    <Separator />
                    <Item
                        onSelect={take(() => {
                            setDraft(row.title);
                            setRenaming(true);
                        })}
                    >
                        <Pencil />
                        {t("history.rename")}
                    </Item>
                </>
            ) : null}
            {row.live && !canRename ? null : (
                <>
                    <Separator />
                    <Item variant="danger" onSelect={take(onDelete)}>
                        <Trash2 />
                        {row.live ? t("code.deleteLive") : t("history.delete")}
                    </Item>
                </>
            )}
        </>
    );

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild disabled={renaming}>
                <div
                    data-code-id={row.id}
                    onMouseDown={holdShiftPress}
                    className={cn(
                        "group/row flex min-w-0 items-center rounded-md",
                        chosen
                            ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                            : active
                              ? "bg-foreground/10"
                              : "hover:bg-card-hover focus-within:bg-card-hover"
                    )}
                >
                    {renaming ? (
                        <Input
                            ref={field}
                            value={draft}
                            maxLength={CODE_TITLE_MAX}
                            aria-label={t("history.name")}
                            onChange={(event) => setDraft(event.target.value)}
                            onBlur={() => finish(true)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    finish(true);
                                } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    finish(false);
                                }
                            }}
                            className="h-8 min-w-0 flex-1"
                        />
                    ) : (
                        <>
                            {/* The same box a chat's row has, shown on hover
                                and kept on screen once anything is picked. */}
                            <span
                                className={cn(
                                    "flex w-6 shrink-0 items-center justify-center ps-1 transition-opacity duration-fast [@media(pointer:coarse)]:w-10",
                                    selecting
                                        ? "opacity-100"
                                        : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:hidden"
                                )}
                            >
                                <Checkbox
                                    checked={chosen}
                                    tabIndex={-1}
                                    aria-label={t("history.selectRow", { title: row.title })}
                                    onChange={() => undefined}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        onPress(event, true);
                                    }}
                                />
                            </span>
                            <button
                                type="button"
                                data-code-open=""
                                onClick={(event) => {
                                    // A Shift press kept the focus where it was
                                    // (so no text is highlighted); it lands here.
                                    event.currentTarget.focus();
                                    onPress(event, false);
                                }}
                                aria-current={active ? "page" : undefined}
                                aria-pressed={selecting ? chosen : undefined}
                                title={`${row.title} (${row.stateLabel}, ${row.repo || t("code.workspace")})`}
                                className={cn(
                                    "min-w-0 flex-1 truncate py-1.5 ps-1 pe-2 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none [@media(hover:none)]:ps-2",
                                    active && "font-medium text-foreground"
                                )}
                            >
                                {row.title}
                            </button>
                            {/* Only while it is at work, as a chat shows its run: a
                                dot for every other state was noise on every row,
                                and the state stays in the row's title. */}
                            {row.state === "working" || row.state === "starting" ? (
                                <span
                                    role="img"
                                    aria-label={row.stateLabel}
                                    title={row.stateLabel}
                                    className="flex shrink-0 items-center px-1"
                                >
                                    <Loader2
                                        aria-hidden
                                        className="size-3.5 text-primary motion-safe:animate-spin"
                                    />
                                </span>
                            ) : null}
                            <span className="me-1 flex shrink-0 items-center">
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            aria-label={t("history.options")}
                                            title={t("history.options")}
                                            className={cn(ROW_ACTION, active && "opacity-100")}
                                        >
                                            <MoreHorizontal className="size-4" />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" onCloseAutoFocus={closeFocus}>
                                        {items(DROPDOWN_PARTS)}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </span>
                        </>
                    )}
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent onCloseAutoFocus={closeFocus}>
                {items(CONTEXT_PARTS)}
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** A session's longest name, as the Agents schema takes it. */
const CODE_TITLE_MAX = 80;

/** "Show more" under a list the server has another page of. */
function MoreButton({ sidebar, list }: { sidebar: PolarSidebar; list: string }) {
    const t = useTranslations("polar");
    if (!sidebar.hasMore(list)) return null;
    return (
        <button
            type="button"
            onClick={() => sidebar.loadMore(list)}
            disabled={sidebar.isLoading(list)}
            className="mt-1 w-full rounded-md px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground hover:bg-card-hover hover:text-foreground disabled:opacity-50"
        >
            {t("history.more")}
        </button>
    );
}

/** A section's heading, as the app rail draws one (`AppSidebar`). */
const HEADING = "text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle";

/** The classes of the "..." and pin buttons: hidden until the row is hovered,
 *  focused or open, always there on a touch screen. */
const ROW_ACTION =
    "inline-flex size-6 shrink-0 [@media(pointer:coarse)]:size-11 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity duration-fast hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100";

function ProjectItem({
    project,
    open,
    onToggle,
    onNew,
    onEdit,
    onDelete,
    onShare,
    onCopy,
    dropping,
    onDragTarget,
    onDropThreads,
    children
}: {
    project: PolarProjectRow;
    open: boolean;
    onToggle: () => void;
    onNew: () => void;
    onEdit: () => void;
    onDelete: () => void;
    onShare: () => void;
    onCopy: () => void;
    /** Chats are being dragged over it. */
    dropping: boolean;
    onDragTarget: (on: boolean) => void;
    /** Chats dropped on it, to file under it. */
    onDropThreads: (ids: string[]) => void;
    children: ReactNode;
}) {
    const t = useTranslations("polar");
    const chose = useRef(false);
    const Icon = open ? FolderOpen : Folder;
    return (
        <div>
            <div
                onDragOver={(event) => {
                    if (project.shared || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    onDragTarget(true);
                }}
                onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        onDragTarget(false);
                }}
                onDrop={(event) => {
                    if (project.shared) return;
                    const ids = draggedThreads(event.dataTransfer.getData(DRAG_TYPE));
                    onDragTarget(false);
                    if (!ids) return;
                    event.preventDefault();
                    onDropThreads(ids);
                }}
                className={cn(
                    "group/row flex min-w-0 items-center rounded-md hover:bg-card-hover",
                    dropping && "bg-primary/15 ring-1 ring-inset ring-primary"
                )}
            >
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={onToggle}
                    title={project.name}
                    className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
                >
                    <Icon className="size-4 shrink-0 text-foreground-subtle" />
                    <span className="min-w-0 truncate">{project.name}</span>
                    {project.shared ? (
                        <Users
                            className="size-3.5 shrink-0 text-foreground-subtle"
                            aria-label={t("history.projectShared")}
                        />
                    ) : null}
                </button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label={t("history.projectOptions")}
                            title={t("history.projectOptions")}
                            className={cn(ROW_ACTION, "me-1")}
                        >
                            <MoreHorizontal className="size-4" />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        align="end"
                        onCloseAutoFocus={(event) => {
                            if (chose.current) keepFocusOnClose(event);
                            chose.current = false;
                        }}
                    >
                        {project.shared ? (
                            <DropdownMenuItem onSelect={onCopy}>
                                <Copy />
                                {t("history.projectCopy")}
                            </DropdownMenuItem>
                        ) : (
                            <>
                                <DropdownMenuItem onSelect={onNew}>
                                    <SquarePen />
                                    {t("history.projectNewChat", { name: project.name })}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onSelect={() => {
                                        chose.current = true;
                                        onEdit();
                                    }}
                                >
                                    <Pencil />
                                    {t("history.editProject")}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onSelect={() => {
                                        chose.current = true;
                                        onShare();
                                    }}
                                >
                                    <Share2 />
                                    {t("history.projectShare")}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    variant="danger"
                                    onSelect={() => {
                                        chose.current = true;
                                        onDelete();
                                    }}
                                >
                                    <Trash2 />
                                    {t("history.projectDelete")}
                                </DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {open ? <div className="ps-4">{children}</div> : null}
        </div>
    );
}

/** A chat's run as a mark beside its name; nothing for one at rest. */
function RunMark({ run, active }: { run: PolarRunView | null; active: boolean }) {
    const t = useTranslations("polar");
    if (!run) return null;
    const label =
        run.state === "running"
            ? t("history.running")
            : run.state === "approval"
              ? t("history.waiting")
              : // The open chat is being read: an unread mark there says nothing.
                run.unread && !active
                ? t("history.unread")
                : null;
    if (!label) return null;
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className="flex shrink-0 items-center px-1"
        >
            {run.state === "running" ? (
                <Loader2 aria-hidden className="size-3.5 text-primary motion-safe:animate-spin" />
            ) : (
                <span
                    aria-hidden
                    className={cn(
                        "size-2 rounded-full",
                        run.state === "approval"
                            ? "bg-warning"
                            : run.state === "failed"
                              ? "bg-danger"
                              : "bg-primary"
                    )}
                />
            )}
        </span>
    );
}

/** The pieces a chat's menu is drawn with: the "..." dropdown and the
 *  right-click (or long-press) menu list the same options. */
interface MenuParts {
    readonly Item: ComponentType<{
        children?: ReactNode;
        onSelect?: (event: Event) => void;
        variant?: "default" | "danger";
        disabled?: boolean;
        asChild?: boolean;
    }>;
    readonly Separator: ComponentType<{ className?: string }>;
    readonly Sub: ComponentType<{ children?: ReactNode }>;
    readonly SubTrigger: ComponentType<{ children?: ReactNode }>;
    readonly SubContent: ComponentType<{ children?: ReactNode; className?: string }>;
    /** How tall a long list of projects may grow before it scrolls. */
    readonly listHeight: string;
}

const DROPDOWN_PARTS: MenuParts = {
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    listHeight:
        "max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto overscroll-contain"
};

const CONTEXT_PARTS: MenuParts = {
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    listHeight:
        "max-h-[min(20rem,var(--radix-context-menu-content-available-height))] overflow-y-auto overscroll-contain"
};

/** The drag of one or more chats onto a project. */
const DRAG_TYPE = "application/x-polar-threads";

/** The ids a drop carries, or null when it is not chats from this list. */
export function draggedThreads(data: string): string[] | null {
    try {
        const ids = polarShared.bulkThreadIdsSchema.safeParse(JSON.parse(data));
        return ids.success ? ids.data : null;
    } catch {
        return null;
    }
}

/** How a row takes part in the selection. */
type RowPick = {
    chosen: boolean;
    /** Something is chosen, so every box stays on screen. */
    selecting: boolean;
    /** How many chats the row's menu acts on: the whole selection when the row
     *  is one of several chosen. */
    many: number;
    /** A press on the row (`toggle` for its box). */
    press: (keys: SelectKeys, toggle: boolean) => void;
    /** The ids a drag from this row carries. */
    dragged: () => string[];
    /** Whether a drag can start here: never on a touch screen, where a long
     *  press is the menu. */
    draggable: boolean;
};

/** What a menu on a selection does. */
type SelectionActions = {
    projects: PolarProjectRow[];
    /** Some chosen chat is filed under a project. */
    filed: boolean;
    exportHref: string;
    onMove: (projectId: string | null) => void;
    onArchive: () => void;
    onDelete: () => void;
    onClear: () => void;
};

function SelectionMenuItems({
    parts,
    selection,
    take
}: {
    parts: MenuParts;
    selection: SelectionActions;
    take: (action: () => void) => () => void;
}) {
    const t = useTranslations("polar");
    const { Item, Separator, Sub, SubTrigger, SubContent } = parts;
    return (
        <>
            <Sub>
                <SubTrigger>
                    <FolderInput />
                    {t("history.move")}
                </SubTrigger>
                <SubContent className={parts.listHeight}>
                    {selection.projects.map((project) => (
                        <Item key={project.id} onSelect={() => selection.onMove(project.id)}>
                            <Folder />
                            <span className="min-w-0 truncate" title={project.name}>
                                {project.name}
                            </span>
                        </Item>
                    ))}
                    {selection.filed ? (
                        <>
                            {selection.projects.length > 0 ? <Separator /> : null}
                            <Item onSelect={() => selection.onMove(null)}>
                                <FolderMinus />
                                {t("history.removeFromProject")}
                            </Item>
                        </>
                    ) : null}
                </SubContent>
            </Sub>
            <Item onSelect={selection.onArchive}>
                <Archive />
                {t("history.archive")}
            </Item>
            <Item asChild>
                <a href={selection.exportHref} download>
                    <FileDown />
                    {t("history.exportSelection")}
                </a>
            </Item>
            <Separator />
            <Item variant="danger" onSelect={take(selection.onDelete)}>
                <Trash2 />
                {t("history.delete")}
            </Item>
            <Separator />
            <Item onSelect={selection.onClear}>
                <X />
                {t("history.clearSelection")}
            </Item>
        </>
    );
}

const EXPORT_FILES = [
    { format: "html", label: "HTML", Icon: FileCode }, // i18n-ignore
    { format: "markdown", label: "Markdown", Icon: FileDown }, // i18n-ignore
    { format: "text", label: null, Icon: FileText },
    { format: "json", label: "JSON", Icon: FileJson }, // i18n-ignore
    { format: "csv", label: "CSV", Icon: FileSpreadsheet } // i18n-ignore
] as const;

/** Kept in step with `lib/polar/export-picture`, which is loaded when one is chosen. */
const PICTURE_FORMATS = ["png", "jpg", "webp", "svg", "pdf"] as const;
type PictureFormat = (typeof PICTURE_FORMATS)[number];

function RowMenuItems({
    parts,
    row,
    actions,
    take,
    onRename,
    onSelectRow
}: {
    parts: MenuParts;
    row: PolarThreadRow;
    actions: RowActions;
    take: (action: () => void) => () => void;
    onRename: () => void;
    onSelectRow: () => void;
}) {
    const t = useTranslations("polar");
    const { Item, Separator, Sub, SubTrigger, SubContent } = parts;
    const toast = useToast();
    const pinned = row.pinnedAt !== null;

    /** Drawn here, not on the server: see `export-picture`. */
    async function exportPicture(chat: PolarThreadRow, format: PictureFormat): Promise<void> {
        const response = await fetch(`/api/polar/threads/${chat.id}/export?format=html`).catch(
            () => null
        );
        try {
            if (!response?.ok) throw new Error("No export.");
            const { pictureOf } = await import("@/lib/polar/export-picture");
            const blob = await pictureOf(await response.text(), format);
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `${chat.title.replace(/[^\p{L}\p{N}]+/gu, "-") || "chat"}.${format}`;
            link.click();
            URL.revokeObjectURL(url);
        } catch (caught) {
            const tall = (caught as Error).name === "PictureTooTall";
            toast.show({ title: t(tall ? "export.tooTall" : "export.failed") });
        }
    }
    const PinIcon = pinned ? PinOff : Pin;
    return (
        <>
            <Item onSelect={() => actions.onOpen(row)}>
                <MessageSquare />
                {t("history.open")}
            </Item>
            <Item asChild>
                <a
                    href={`/polar?thread=${encodeURIComponent(row.id)}`}
                    target="_blank"
                    rel="noopener"
                >
                    <ExternalLink />
                    {t("history.openNewTab")}
                </a>
            </Item>
            <Item onSelect={onSelectRow}>
                <SquareCheck />
                {t("history.select")}
            </Item>
            <Separator />
            <Item onSelect={take(onRename)}>
                <Pencil />
                {t("history.rename")}
            </Item>
            <Item onSelect={() => actions.onPin(row, !pinned)}>
                <PinIcon />
                {t(pinned ? "history.unpin" : "history.pin")}
            </Item>
            <Separator />
            <Item onSelect={take(() => actions.onShare(row))}>
                <Share2 />
                {t("history.share")}
            </Item>
            <Sub>
                <SubTrigger>
                    <FileDown />
                    {t("export.title")}
                </SubTrigger>
                <SubContent>
                    {EXPORT_FILES.map(({ format, label, Icon }) => (
                        <Item key={format} asChild>
                            <a
                                href={`/api/polar/threads/${row.id}/export?format=${format}`}
                                download
                            >
                                <Icon />
                                {label ?? t("export.text")}
                            </a>
                        </Item>
                    ))}
                    <Separator />
                    {PICTURE_FORMATS.map((format) => (
                        <Item key={format} onSelect={take(() => void exportPicture(row, format))}>
                            {format === "pdf" ? <FileText /> : <FileImage />}
                            {format.toUpperCase()}
                        </Item>
                    ))}
                </SubContent>
            </Sub>
            <Separator />
            <Item onSelect={() => actions.onArchive(row)}>
                <Archive />
                {t("history.archive")}
            </Item>
            <Item variant="danger" onSelect={take(() => actions.onDelete(row))}>
                <Trash2 />
                {t("history.delete")}
            </Item>
            <Separator />
            <Sub>
                <SubTrigger>
                    <FolderInput />
                    {t("history.move")}
                </SubTrigger>
                <SubContent className={parts.listHeight}>
                    {actions.projects.map((project) => (
                        <Item
                            key={project.id}
                            disabled={project.id === row.projectId}
                            onSelect={() => actions.onMove(row, project.id)}
                        >
                            <Folder />
                            <span className="min-w-0 truncate" title={project.name}>
                                {project.name}
                            </span>
                        </Item>
                    ))}
                    <Item onSelect={take(() => actions.onMoveToNew(row))}>
                        <FolderPlus />
                        {t("history.newProject")}
                    </Item>
                    {row.projectId ? (
                        <>
                            <Separator />
                            <Item onSelect={() => actions.onMove(row, null)}>
                                <FolderMinus />
                                {t("history.removeFromProject")}
                            </Item>
                        </>
                    ) : null}
                </SubContent>
            </Sub>
        </>
    );
}

function ThreadItem({
    row,
    active,
    run,
    actions,
    pick,
    selection
}: {
    row: PolarThreadRow;
    active: boolean;
    run: PolarRunView | null;
    actions: RowActions;
    pick: RowPick;
    selection: SelectionActions;
}) {
    const t = useTranslations("polar");
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(row.title);
    // Whether the menu closed because an option was taken: then the focus goes
    // to what the option opened, not back to the "..." button.
    const chose = useRef(false);
    const field = useDeferredFocus<HTMLInputElement>(renaming);
    const pinned = row.pinnedAt !== null;
    const PinIcon = pinned ? PinOff : Pin;
    const pinLabel = t(pinned ? "history.unpin" : "history.pin");
    const take = (action: () => void) => () => {
        chose.current = true;
        action();
    };
    const closeFocus = (event: Event) => {
        if (chose.current) keepFocusOnClose(event);
        chose.current = false;
    };
    const items = (parts: MenuParts) =>
        pick.many > 1 ? (
            <SelectionMenuItems parts={parts} selection={selection} take={take} />
        ) : (
            <RowMenuItems
                parts={parts}
                row={row}
                actions={actions}
                take={take}
                onRename={() => {
                    setDraft(row.title);
                    setRenaming(true);
                }}
                onSelectRow={() => pick.press({ ctrlKey: true }, true)}
            />
        );

    const finish = (save: boolean) => {
        setRenaming(false);
        if (!save) return;
        const title = polarShared.threadTitleSchema.safeParse(draft);
        if (title.success && title.data !== row.title) actions.onRename(row, title.data);
    };

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild disabled={renaming}>
                <div
                    data-thread-id={row.id}
                    onMouseDown={holdShiftPress}
                    draggable={pick.draggable && !renaming}
                    onDragStart={(event) => {
                        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(pick.dragged()));
                        event.dataTransfer.effectAllowed = "move";
                    }}
                    className={cn(
                        "group/row flex min-w-0 items-center rounded-md",
                        pick.chosen
                            ? "bg-primary/10 ring-1 ring-inset ring-primary/40"
                            : active
                              ? "bg-foreground/10"
                              : "hover:bg-card-hover focus-within:bg-card-hover"
                    )}
                >
                    {renaming ? null : (
                        <span className="relative flex w-[30px] shrink-0 items-center ps-2 [@media(pointer:coarse)]:w-10">
                            <MessageSquare
                                aria-hidden
                                className={cn(
                                    "size-4 text-foreground-subtle transition-opacity duration-fast group-focus-within/row:opacity-0 group-hover/row:opacity-0 [@media(hover:none)]:!opacity-100",
                                    pick.selecting && "!opacity-0"
                                )}
                            />
                            <span
                                className={cn(
                                    "absolute inset-y-0 start-2 flex items-center transition-opacity duration-fast",
                                    pick.selecting
                                        ? "opacity-100"
                                        : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:hidden"
                                )}
                            >
                                <Checkbox
                                    checked={pick.chosen}
                                    tabIndex={-1}
                                    aria-label={t("history.selectRow", { title: row.title })}
                                    onChange={() => undefined}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        pick.press(event, true);
                                    }}
                                />
                            </span>
                        </span>
                    )}
                    {renaming ? (
                        <Input
                            ref={field}
                            value={draft}
                            maxLength={polarShared.POLAR_TITLE_MAX}
                            aria-label={t("history.name")}
                            onChange={(event) => setDraft(event.target.value)}
                            onBlur={() => finish(true)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    finish(true);
                                } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    finish(false);
                                }
                            }}
                            className="h-8 min-w-0 flex-1"
                        />
                    ) : (
                        <button
                            type="button"
                            data-thread-open=""
                            onClick={(event) => {
                                // A Shift press kept the focus where it was (so
                                // no text is highlighted); it lands here.
                                event.currentTarget.focus();
                                pick.press(event, false);
                            }}
                            aria-current={active ? "page" : undefined}
                            aria-pressed={pick.selecting ? pick.chosen : undefined}
                            title={row.title}
                            className={cn(
                                "min-w-0 flex-1 truncate py-1.5 ps-1 pe-2 text-start text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none [@media(hover:none)]:ps-2",
                                active && "font-medium text-foreground"
                            )}
                        >
                            {row.title}
                        </button>
                    )}
                    {renaming ? null : <RunMark run={run} active={active} />}
                    {renaming ? null : (
                        <span className="me-1 flex shrink-0 items-center">
                            <button
                                type="button"
                                aria-label={pinLabel}
                                title={pinLabel}
                                aria-pressed={pinned}
                                onClick={() => actions.onPin(row, !pinned)}
                                className={cn(ROW_ACTION, active && "opacity-100")}
                            >
                                <PinIcon className="size-3.5" />
                            </button>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label={t("history.options")}
                                        title={t("history.options")}
                                        className={cn(ROW_ACTION, active && "opacity-100")}
                                    >
                                        <MoreHorizontal className="size-4" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" onCloseAutoFocus={closeFocus}>
                                    {items(DROPDOWN_PARTS)}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </span>
                    )}
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent onCloseAutoFocus={closeFocus}>
                {items(CONTEXT_PARTS)}
            </ContextMenuContent>
        </ContextMenu>
    );
}
/** What is chosen, and what can be done to all of it at once. */
function SelectionBar({ count, actions }: { count: number; actions: SelectionActions }) {
    const t = useTranslations("polar");
    const label =
        count >= polarShared.POLAR_BULK_MAX
            ? t("history.selectedMost", { count })
            : t("history.selected", { count });
    return (
        <div
            role="toolbar"
            aria-label={t("history.selectionActions")}
            className="mx-2 mb-1 flex min-w-0 shrink-0 items-center gap-0.5 rounded-md bg-primary/10 py-0.5 ps-2 pe-0.5"
        >
            <span
                className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground"
                aria-live="polite"
                title={label}
            >
                {label}
            </span>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        aria-label={t("history.move")}
                        title={t("history.move")}
                        className={BAR_ACTION}
                    >
                        <FolderInput className="size-4" />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    align="end"
                    className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto overscroll-contain"
                >
                    {actions.projects.map((project) => (
                        <DropdownMenuItem
                            key={project.id}
                            onSelect={() => actions.onMove(project.id)}
                        >
                            <Folder />
                            <span className="min-w-0 truncate" title={project.name}>
                                {project.name}
                            </span>
                        </DropdownMenuItem>
                    ))}
                    {actions.filed ? (
                        <>
                            {actions.projects.length > 0 ? <DropdownMenuSeparator /> : null}
                            <DropdownMenuItem onSelect={() => actions.onMove(null)}>
                                <FolderMinus />
                                {t("history.removeFromProject")}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {actions.projects.length === 0 && !actions.filed ? (
                        <p className="px-2 py-1.5 text-xs text-muted-foreground">
                            {t("history.projectEmpty")}
                        </p>
                    ) : null}
                </DropdownMenuContent>
            </DropdownMenu>
            <button
                type="button"
                aria-label={t("history.archive")}
                title={t("history.archive")}
                onClick={actions.onArchive}
                className={BAR_ACTION}
            >
                <Archive className="size-4" />
            </button>
            <a
                href={actions.exportHref}
                download
                aria-label={t("history.exportSelection")}
                title={t("history.exportSelection")}
                className={BAR_ACTION}
            >
                <FileDown className="size-4" />
            </a>
            <button
                type="button"
                aria-label={t("history.delete")}
                title={t("history.delete")}
                onClick={actions.onDelete}
                className={cn(BAR_ACTION, "hover:text-danger")}
            >
                <Trash2 className="size-4" />
            </button>
            <button
                type="button"
                aria-label={t("history.clearSelection")}
                title={t("history.clearSelection")}
                onClick={actions.onClear}
                className={BAR_ACTION}
            >
                <X className="size-4" />
            </button>
        </div>
    );
}

const BAR_ACTION =
    "inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:size-11";

/**
 * Search over every chat's title and message text, on the server, twenty at a
 * time. With nothing typed it offers the archived chats, which is where an
 * archived chat is found again and restored.
 */
function SearchDialog({
    sidebar,
    codeSearch,
    onClose,
    onOpen
}: {
    sidebar: PolarSidebar;
    /** Whether Code is open to this person, so their sessions are searched too. */
    codeSearch: boolean;
    onClose: () => void;
    onOpen: (row: PolarThreadRow) => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState("");
    const [archived, setArchived] = useState(false);
    const [results, setResults] = useState<PolarThreadRow[] | null>(null);
    const [more, setMore] = useState(false);
    const [page, setPage] = useState(0);
    const [failed, setFailed] = useState(false);
    /** The last archived chat the server sent: the next page starts after it. */
    const archivedCursor = useRef<string | null>(null);
    const query = polarShared.searchTextSchema.safeParse(text);
    const words = query.success ? query.data : "";

    useEffect(() => {
        if (!archived && !words) {
            setResults(null);
            return;
        }
        const controller = new AbortController();
        const timer = window.setTimeout(
            () => {
                const after = page > 0 ? archivedCursor.current : null;
                const url = archived
                    ? `/api/polar/threads?view=archived${after ? `&cursor=${encodeURIComponent(after)}` : ""}`
                    : `/api/polar/search?q=${encodeURIComponent(words)}&page=${page}`;
                setFailed(false);
                fetch(url, { signal: controller.signal })
                    .then((response) => (response.ok ? response.json() : Promise.reject()))
                    .then(
                        (data: {
                            threads?: PolarThreadRow[];
                            results?: PolarThreadRow[];
                            more?: boolean;
                        }) => {
                            const found = data.results ?? data.threads ?? [];
                            if (archived)
                                archivedCursor.current = found.at(-1)?.id ?? archivedCursor.current;
                            setResults((current) =>
                                page > 0 ? [...(current ?? []), ...found] : found
                            );
                            setMore(Boolean(data.more));
                        }
                    )
                    .catch(() => {
                        if (!controller.signal.aborted) setFailed(true);
                    });
            },
            archived ? 0 : 250
        );
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [archived, words, page]);

    const restore = (row: PolarThreadRow) => {
        sidebar.know(row);
        setResults((current) => current?.filter((entry) => entry.id !== row.id) ?? null);
        void sidebar.setArchived(row.id, false);
    };

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="flex max-h-[min(36rem,85dvh)] max-w-lg flex-col gap-3">
                <DialogHeader>
                    <DialogTitle>{t(archived ? "history.archived" : "history.search")}</DialogTitle>
                    <DialogDescription className={archived ? "sr-only" : undefined}>
                        {t(codeSearch ? "history.searchHintCode" : "history.searchHint")}
                    </DialogDescription>
                </DialogHeader>
                {archived ? null : (
                    <Input
                        autoFocus
                        type="search"
                        value={text}
                        aria-label={t("history.searchLabel")}
                        placeholder={t("history.search")}
                        onChange={(event) => {
                            setText(event.target.value);
                            setPage(0);
                        }}
                    />
                )}
                <div className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {failed ? (
                        <p className="px-2 py-1.5 text-sm text-danger">
                            {t("history.searchFailed")}
                        </p>
                    ) : results === null ? null : results.length === 0 ? (
                        <p className="px-2 py-1.5 text-sm text-muted-foreground">
                            {t(archived ? "history.archivedEmpty" : "history.searchEmpty")}
                        </p>
                    ) : (
                        <ul>
                            {results.map((row) => (
                                <li
                                    key={row.id}
                                    className="group/row flex min-w-0 items-center gap-1 rounded-md hover:bg-card-hover"
                                >
                                    <button
                                        type="button"
                                        title={row.title}
                                        onClick={() => onOpen(row)}
                                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-start text-sm text-foreground"
                                    >
                                        <span className="min-w-0 truncate">{row.title}</span>
                                        {row.archivedAt && !archived ? (
                                            <span
                                                className="min-w-0 max-w-full shrink-0 truncate rounded bg-muted px-1.5 text-xs text-muted-foreground"
                                                title={t("history.archivedBadge")}
                                            >
                                                {t("history.archivedBadge")}
                                            </span>
                                        ) : null}
                                    </button>
                                    {row.archivedAt ? (
                                        <IconButton
                                            label={t("history.unarchive")}
                                            onClick={() => restore(row)}
                                        >
                                            <ArchiveRestore className="size-4" />
                                        </IconButton>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                    {codeSearch && !archived && words ? (
                        <CodeSearchResults words={words} onOpen={onClose} />
                    ) : null}
                    {more ? (
                        <button
                            type="button"
                            onClick={() => setPage(page + 1)}
                            className="mt-1 w-full rounded-md px-2 py-1.5 text-start text-sm text-muted-foreground hover:bg-card-hover hover:text-foreground"
                        >
                            {t("history.more")}
                        </button>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                            setArchived(!archived);
                            setResults(null);
                            setPage(0);
                        }}
                    >
                        {archived ? <Search className="size-4" /> : <Archive className="size-4" />}
                        {t(archived ? "history.search" : "history.archived")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The person's Code sessions matching the search, from the server. */
function CodeSearchResults({ words, onOpen }: { words: string; onOpen: () => void }) {
    const t = useTranslations("polar");
    const [hits, setHits] = useState<SessionSearchHit[] | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            setFailed(false);
            fetch(`/api/polar/code/search?q=${encodeURIComponent(words)}`, {
                signal: controller.signal
            })
                .then((response) => (response.ok ? response.json() : Promise.reject()))
                .then((data: { value?: { results?: SessionSearchHit[] } }) =>
                    setHits(data.value?.results ?? [])
                )
                .catch(() => {
                    if (!controller.signal.aborted) setFailed(true);
                });
        }, 250);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [words]);

    if (!failed && (hits === null || hits.length === 0)) return null;
    return (
        <section className="mt-2" aria-label={t("history.codeSessions")}>
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {t("history.codeSessions")}
            </h3>
            {failed ? (
                <p className="px-2 py-1.5 text-sm text-danger">{t("history.searchFailed")}</p>
            ) : (
                <ul>
                    {(hits ?? []).map((hit) => (
                        <li key={hit.id} className="rounded-md hover:bg-card-hover">
                            <Link
                                href={`/polar?session=${encodeURIComponent(hit.id)}`}
                                prefetch={false}
                                onClick={onOpen}
                                title={hit.title}
                                className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-sm text-foreground"
                            >
                                <span className="min-w-0 truncate">{hit.title}</span>
                                {hit.repoFullName ? (
                                    <span
                                        className="min-w-0 shrink truncate text-xs text-muted-foreground"
                                        title={hit.repoFullName}
                                    >
                                        {hit.repoFullName}
                                    </span>
                                ) : null}
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

/** A new project, or an existing one's name and instructions. */
const NO_PROJECTS: readonly PolarProjectRow[] = [];
/** Never a repository's name: those have an owner before a slash. */
const NO_REPO_VALUE = "none";

const repoName = (entry: { name: string }) => entry.name;

/** A page of the repositories the person reaches, for the project's picker. */
const loadRepos: AsyncLoad<{ id: string; name: string }> = async ({ query, cursor }) => {
    const page = await readPoll<{
        items: { id: string; name: string }[];
        next: string | null;
    } | null>("/api/polar/code/repos", { query, ...(cursor ? { cursor } : {}) });
    return page ?? { items: [], next: null };
};

function ProjectDialog({
    project,
    start,
    repos,
    onClose,
    onSave
}: {
    project: PolarProjectRow | null;
    start?: { name: string; repo: string };
    /** Whether it can be about a repository. */
    repos: boolean;
    onClose: () => void;
    onSave: (input: { name: string; instructions: string; repo?: string }) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(project?.name ?? start?.name ?? "");
    const kept = project?.repo ?? "";
    const [repo, setRepo] = useState(project ? kept : (start?.repo ?? ""));
    const [instructions, setInstructions] = useState(project?.instructions ?? "");
    const [saving, setSaving] = useState(false);
    const parsedName = polarShared.projectNameSchema.safeParse(name);
    const parsedInstructions = polarShared.projectInstructionsSchema.safeParse(instructions);
    const unchanged =
        project !== null &&
        parsedName.success &&
        parsedName.data === project.name &&
        parsedInstructions.success &&
        parsedInstructions.data === project.instructions &&
        repo === kept;
    const ready = parsedName.success && parsedInstructions.success && !unchanged && !saving;

    const submit = async () => {
        if (!ready || !parsedName.success || !parsedInstructions.success) return;
        setSaving(true);
        const saved = await onSave({
            name: parsedName.data,
            instructions: parsedInstructions.data,
            ...(repos ? { repo } : {})
        });
        setSaving(false);
        if (saved) onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="max-w-lg" aria-describedby={undefined}>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>
                            {t(project ? "history.editProject" : "history.newProject")}
                        </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-1">
                        <label
                            htmlFor="polar-project-name"
                            className="text-xs text-muted-foreground"
                        >
                            {t("history.projectName")} *
                        </label>
                        <Input
                            id="polar-project-name"
                            autoFocus
                            required
                            value={name}
                            maxLength={polarShared.POLAR_PROJECT_NAME_MAX}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </div>
                    {repos ? (
                        <div className="space-y-1">
                            <label
                                htmlFor="polar-project-repo"
                                className="text-xs text-muted-foreground"
                            >
                                {t("bench.repo")}
                            </label>
                            <AsyncSelect
                                id="polar-project-repo"
                                value={repo || NO_REPO_VALUE}
                                selectedLabel={repo || t("bench.noRepo")}
                                onValueChange={(value) =>
                                    setRepo(value === NO_REPO_VALUE ? "" : value)
                                }
                                load={loadRepos}
                                cacheKey="polar-project-repos"
                                itemValue={repoName}
                                itemLabel={repoName}
                                fixed={[{ value: NO_REPO_VALUE, label: t("bench.noRepo") }]}
                                placeholder={t("bench.noRepo")}
                                searchPlaceholder={t("code.searchRepos")}
                                emptyText={t("code.noRepoMatch")}
                            />
                            <p className="text-xs text-muted-foreground">{t("bench.repoHint")}</p>
                        </div>
                    ) : null}
                    <div className="space-y-1">
                        <label
                            htmlFor="polar-project-instructions"
                            className="text-xs text-muted-foreground"
                        >
                            {t("history.projectInstructions")}
                        </label>
                        <Textarea
                            id="polar-project-instructions"
                            aria-describedby="polar-project-hint"
                            rows={6}
                            value={instructions}
                            maxLength={polarShared.POLAR_PROJECT_INSTRUCTIONS_MAX}
                            onChange={(event) => setInstructions(event.target.value)}
                        />
                        <p id="polar-project-hint" className="text-xs text-muted-foreground">
                            {t("history.projectHint")}
                        </p>
                    </div>
                    {project ? <KnowledgeAttach target={{ projectId: project.id }} /> : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("history.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!ready} disabled={saving}>
                            {t(project ? "history.projectSave" : "history.projectCreate")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
