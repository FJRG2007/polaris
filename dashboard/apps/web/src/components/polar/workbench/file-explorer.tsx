"use client";

/** The files of a session's checkout as a folder tree, as the agent has them
 *  now. A press previews a file in a tab; a double press keeps it open. Files
 *  are made, renamed, moved, copied and deleted here too. */

import { EXTRA_MARK, shownPath } from "@/lib/agents/extra-repos";
import { rawUrl } from "./file-view";
import { pickForSession, usePolarPane } from "./pane";
import { readStored, writeStored } from "@/lib/polar/stored";
import { Download, Eye, EyeOff, MessageSquarePlus } from "lucide-react";
import * as ui from "@polaris/ui";
import { useUnlisted } from "./use-unlisted";
import { refreshGit, useGitFeed } from "./git-feed";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as tree from "@/lib/polar/workbench/file-tree";
import * as gitView from "@/lib/polar/workbench/git-view";
import { copyText } from "@/lib/context-menu/editing";
import { carriesFiles } from "@/components/file-drop";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { useConfirm } from "@/components/confirm-dialog";
import { keepFiles } from "@/lib/polar/phone/undo";
import type { FilesAnswer } from "@/lib/agents/session-files";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import * as checkout from "@/components/agents/sessions/checkout-client";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode
} from "react";
import {
    ChevronRight,
    ChevronsDownUp,
    Columns2,
    CornerUpRight,
    Copy,
    CopyPlus,
    FileCode2,
    FilePlus2,
    FolderPlus,
    FolderTree,
    Pencil,
    RefreshCw,
    Search,
    Trash2,
    Undo2,
    Upload
} from "lucide-react";

const FILES_MS = 20_000;
const ROW_PX = 24;
const FOUND_MOST = 300;
const DRAGGED = "application/x-polaris-path";
/** How many steps can be taken back. */
const UNDO_STEPS = 20;

/** A step done to the files, and how to take it back. */
interface Undoable {
    readonly said: string;
    readonly back: () => Promise<void>;
}

/** The name being typed: of something new in `folder`, or of `path`. */
type Naming =
    | { readonly kind: "file" | "folder"; readonly folder: string }
    | { readonly kind: "rename"; readonly path: string };

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

export function FileExplorer({
    sessionId,
    live,
    stamp,
    active,
    onOpen,
    onMoved
}: {
    sessionId: string;
    live: boolean;
    /** Changes when the agent wrote something. */
    stamp: string;
    /** The file on screen, marked in the tree. */
    active: string | null;
    onOpen: (path: string, how: { keep: boolean; beside?: boolean }) => void;
    /** A file or folder went somewhere else, or with null away, so the tabs
     *  showing it follow. */
    onMoved: (from: string, to: string | null) => void;
}) {
    const t = useTranslations("polar");
    const [list, setList] = useState<FilesAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const [cursor, setCursor] = useState<string | null>(null);
    const [naming, setNaming] = useState<Naming | null>(null);
    /** Folders made here with nothing in them yet, which git does not list. */
    const [made, setMade] = useState<readonly string[]>([]);
    const [over, setOver] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();
    const [choose, chooser] = useChooseFiles();
    const [steps, setSteps] = useState<readonly Undoable[]>([]);
    const [uploading, setUploading] = useState<{ at: number; of: number } | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const turn = useRef(0);

    const read = useCallback(
        async (signal?: AbortSignal) => {
            const mine = ++turn.current;
            try {
                const result = await polls.sessionFiles(sessionId, signal);
                if (mine !== turn.current) return;
                if (result?.answer) setList(result.answer);
                setFailed(!result?.answer);
            } catch {
                if (!signal?.aborted && mine === turn.current) setFailed(true);
            }
        },
        [sessionId]
    );
    useEffect(() => {
        const controller = new AbortController();
        void read(controller.signal);
        const timer = live
            ? window.setInterval(() => {
                  if (document.visibilityState === "visible") void read(controller.signal);
              }, FILES_MS)
            : undefined;
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live, stamp]);

    const pane = usePolarPane();
    const { status } = useGitFeed(sessionId, live, stamp);
    const marks = useMemo(() => gitView.marksOf(status), [status]);
    const listed = list?.kind === "files" ? list.paths : null;
    // git still lists a file that was deleted and not committed.
    // Shown unless somebody hides them, as before there was a choice.
    const [dots, setDots] = useState(true);
    useEffect(() => setDots(readStored(DOTS_KEY) !== "hidden"), []);
    const showDots = () => {
        writeStored(DOTS_KEY, dots ? "hidden" : "shown");
        setDots(!dots);
    };
    const unlisted = useUnlisted(sessionId, live, stamp, open, (why) =>
        setProblem(t(`bench.problem.${why}`))
    );
    const paths = useMemo(
        () =>
            listed?.filter(
                (path) =>
                    marks.files.get(path)?.tone !== "deleted" &&
                    !unlisted.links.has(path) &&
                    (dots || !tree.isDotPath(path))
            ) ?? null,
        [listed, marks, dots, unlisted]
    );
    const root = useMemo(() => {
        const shown = (path: string) => dots || !tree.isDotPath(path);
        return tree.treeOf(
            [...(paths ?? []), ...unlisted.files.filter(shown)],
            [...made, ...unlisted.folders.filter(shown)]
        );
    }, [paths, made, dots, unlisted]);
    const rows = useMemo(
        () =>
            query.trim()
                ? tree.searchFiles(paths ?? [], query, FOUND_MOST)
                : tree.treeRows(root, open),
        [paths, root, open, query]
    );
    // The field for a new name takes a row of its own, first in its folder.
    const at =
        naming && naming.kind !== "rename"
            ? naming.folder
                ? rows.findIndex((row) => row.path === naming.folder) + 1
                : 0
            : -1;
    const virtual = useVirtualizer({
        count: rows.length + (at >= 0 ? 1 : 0),
        getScrollElement: () => scroller.current,
        estimateSize: () => ROW_PX,
        overscan: 12,
        getItemKey: (index) =>
            index === at ? "" : rows[at >= 0 && index > at ? index - 1 : index]!.path
    });

    const toggle = (path: string) =>
        setOpen((now) => {
            const next = new Set(now);
            if (!next.delete(path)) next.add(path);
            return next;
        });
    const press = (row: tree.TreeRow, keep: boolean) => {
        setCursor(row.path);
        if (row.folder) toggle(row.path);
        else onOpen(row.path, { keep });
    };

    /** Draws the change, asks for it, and reads the files again whichever way it went. */
    const run = async (
        change: (paths: readonly string[]) => string[],
        ask: () => Promise<checkout.StepAnswer>
    ): Promise<boolean> => {
        setProblem(null);
        turn.current += 1;
        setList((now) => (now?.kind === "files" ? { ...now, paths: change(now.paths) } : now));
        const answer = await ask().catch((): checkout.StepAnswer => ({
            ok: false,
            problem: "offline"
        }));
        if (!answer.ok) {
            // For a file that must be new, "changed" is that there is one.
            const why = answer.problem === "changed" ? "exists" : (answer.problem ?? "failed");
            setProblem(t(`bench.problem.${why}`));
        }
        void read();
        unlisted.reload();
        void refreshGit(sessionId);
        return answer.ok;
    };
    const did = (said: string, back: () => Promise<void>) =>
        setSteps((now) => [...now.slice(1 - UNDO_STEPS), { said, back }]);
    const undo = () => {
        const last = steps.at(-1);
        if (!last) return;
        setSteps(steps.slice(0, -1));
        void last.back();
    };
    /** Takes away what a step here made; one written in since is asked about. */
    const unmake = async (path: string, folder: boolean) => {
        if (!folder) {
            const now = await polls.sessionFile({ sessionId, path }).catch(() => null);
            const file = now?.answer;
            if (file?.kind === "text" && file.text !== "") {
                const ok = await confirm({
                    title: t("bench.files.deleteTitle", { name: path }),
                    description: t("bench.files.deleteFile"),
                    confirmLabel: t("bench.files.delete"),
                    danger: true
                });
                if (!ok) return;
            }
        }
        const done = await run(
            (now) => gitView.withMoved(now, path, null),
            () => checkout.deletePaths(sessionId, [path])
        );
        if (!done) return;
        setMade((now) => gitView.withMoved(now, path, null));
        onMoved(path, null);
    };
    const move = async (from: string, to: string, undone = false) => {
        if (from === to) return;
        const done = await run(
            (now) => gitView.withMoved(now, from, to),
            () => checkout.movePath(sessionId, { from, to, copy: false })
        );
        if (!done) return;
        setMade((now) => gitView.withMoved(now, from, to));
        onMoved(from, to);
        if (!undone) did(t("bench.files.moved", { name: to }), () => move(to, from, true));
    };
    const name = async (typed: string) => {
        const what = naming;
        setNaming(null);
        const clean = typed.trim().replace(/^\/+|\/+$/g, "");
        if (!what || !clean) return;
        if (what.kind === "rename") return move(what.path, inside(folderOf(what.path), clean));
        const path = inside(what.folder, clean);
        if (what.kind === "folder") {
            setMade((now) => [...now, path]);
            const done = await run(
                (now) => [...now],
                () => checkout.makeFolder(sessionId, path)
            );
            if (!done) return setMade((now) => now.filter((each) => each !== path));
            did(t("bench.files.created", { name: path }), () => unmake(path, true));
            return;
        }
        const done = await run(
            (now) => (now.includes(path) ? [...now] : [...now, path]),
            () => checkout.makeFile(sessionId, path)
        );
        if (!done) return;
        did(t("bench.files.created", { name: path }), () => unmake(path, false));
        onOpen(path, { keep: true });
    };
    const duplicate = (row: tree.TreeRow) => {
        const taken = (path: string) =>
            (paths ?? []).some((each) => each === path || each.startsWith(`${path}/`));
        const to = gitView.copyName(row.path, t("bench.files.copyWord"), taken);
        void run(
            (now) => [
                ...now,
                ...gitView.withMoved(
                    now.filter((each) => each === row.path || each.startsWith(`${row.path}/`)),
                    row.path,
                    to
                )
            ],
            () => checkout.movePath(sessionId, { from: row.path, to, copy: true })
        ).then((done) => {
            if (done)
                did(t("bench.files.created", { name: to }), () => unmake(to, row.folder));
        });
    };
    const remove = async (row: tree.TreeRow) => {
        const ok = await confirm({
            title: t("bench.files.deleteTitle", { name: row.name }),
            description: t(row.folder ? "bench.files.deleteFolder" : "bench.files.deleteFile"),
            confirmLabel: t("bench.files.delete"),
            danger: true
        });
        if (!ok) return;
        // Only a file readable as text can be kept; a folder cannot.
        const kept = row.folder ? null : await keepFiles(sessionId, [row.path]);
        const done = await run(
            (now) => gitView.withMoved(now, row.path, null),
            () => checkout.deletePaths(sessionId, [row.path])
        );
        if (!done) return;
        setMade((now) => gitView.withMoved(now, row.path, null));
        onMoved(row.path, null);
        if (kept)
            did(t("bench.files.deleted", { name: row.path }), async () => {
                if (!(await kept())) setProblem(t("bench.problem.failed"));
                void read();
                void refreshGit(sessionId);
            });
    };
    const add = (kind: "file" | "folder", folder: string) => {
        setQuery("");
        if (folder) setOpen((now) => new Set(now).add(folder));
        setNaming({ kind, folder });
        // Right under its folder, wherever the list was scrolled to.
        if (!folder) scroller.current?.scrollTo({ top: 0 });
    };
    const drop = (from: string, folder: string) => {
        setOver(null);
        if (!from || folder === from || folder.startsWith(`${from}/`)) return;
        void move(from, inside(folder, from.slice(from.lastIndexOf("/") + 1)));
    };
    /** One file at a time, asking before anything is replaced. */
    const upload = async (folder: string, files: readonly File[]) => {
        setOver(null);
        if (uploading || files.length === 0) return;
        setProblem(null);
        for (const [index, file] of files.entries()) {
            setUploading({ at: index + 1, of: files.length });
            const path = inside(folder, file.name);
            const send = (replace: boolean) =>
                checkout
                    .uploadFile(sessionId, path, file, replace)
                    .catch((): checkout.StepAnswer => ({ ok: false, problem: "offline" }));
            let answer = await send(false);
            if (answer.problem === "exists") {
                const ok = await confirm({
                    title: t("bench.files.replaceTitle", { name: file.name }),
                    description: t("bench.files.replaceBody"),
                    confirmLabel: t("bench.files.replace"),
                    danger: true
                });
                if (!ok) continue;
                answer = await send(true);
            }
            if (!answer.ok) {
                setProblem(`${file.name}: ${t(`bench.problem.${answer.problem ?? "failed"}`)}`);
                break;
            }
        }
        setUploading(null);
        if (folder) setOpen((now) => new Set(now).add(folder));
        void read();
        void refreshGit(sessionId);
    };
    const pick = async (folder: string) => upload(folder, await choose({ multiple: true }));
    const dropsOn = (folder: string) =>
        live
            ? {
                  onDragOver: (event: React.DragEvent) => {
                      if (!event.dataTransfer.types.includes(DRAGGED) && !carriesFiles(event)) return;
                      event.preventDefault();
                      event.stopPropagation();
                      setOver(folder);
                  },
                  onDrop: (event: React.DragEvent) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!carriesFiles(event))
                          return drop(event.dataTransfer.getData(DRAGGED), folder);
                      // A dropped folder cannot be read as one file: left out.
                      const dropped = Array.from(event.dataTransfer.items)
                          .filter((item) => item.webkitGetAsEntry?.()?.isDirectory !== true)
                          .map((item) => item.getAsFile())
                          .filter((file): file is File => file !== null);
                      void upload(folder, dropped);
                  }
              }
            : {};

    const onKey = (event: KeyboardEvent) => {
        // A key pressed in the field that names something is the field's.
        if (event.target !== event.currentTarget) return;
        const here = rows.findIndex((row) => row.path === cursor);
        const row = rows[here];
        const go = (to: number) => {
            const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
            if (!next) return;
            setCursor(next.path);
            virtual.scrollToIndex(rows.indexOf(next));
        };
        if (event.key === "ArrowDown") go(here + 1);
        else if (event.key === "ArrowUp") go(here - 1);
        else if (event.key === "Home") go(0);
        else if (event.key === "End") go(rows.length - 1);
        else if (event.key === "ArrowRight" && row?.folder)
            row.open ? go(here + 1) : toggle(row.path);
        else if (event.key === "ArrowLeft" && row) {
            if (row.folder && row.open) toggle(row.path);
            else {
                let parent = here - 1;
                while (parent >= 0 && rows[parent]!.depth >= row.depth) parent -= 1;
                go(parent);
            }
        } else if (event.key === "Enter" && row) press(row, true);
        else if (event.key === " " && row) press(row, false);
        else if (event.key === "F2" && row && live && !row.path.startsWith(EXTRA_MARK)) setNaming({ kind: "rename", path: row.path });
        else if (event.key === "Delete" && row && live) void remove(row);
        else if (event.key === "z" && (event.ctrlKey || event.metaKey) && live) undo();
        else return;
        event.preventDefault();
    };

    if (list?.kind === "unavailable")
        return (
            <ui.EmptyState
                icon={<FolderTree className="size-5" />}
                title={t("code.pane.filesUnavailable")}
            />
        );
    const header = (label: string, icon: ReactNode, onClick: () => void) => (
        <ui.Button
            variant="ghost"
            size="icon-sm"
            onClick={onClick}
            aria-label={label}
            title={label}
        >
            {icon}
        </ui.Button>
    );
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {confirmDialog}
            {chooser}
            <div className="flex shrink-0 items-center gap-0.5 p-2">
                <div className="relative me-1 min-w-0 flex-1">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <ui.Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("code.pane.search")}
                        aria-label={t("code.pane.search")}
                        className="h-7 ps-7 text-[0.8125rem] [@media(pointer:coarse)]:h-11"
                    />
                </div>
                {live
                    ? header(t("bench.files.newFile"), <FilePlus2 className="size-3.5" />, () =>
                          add("file", "")
                      )
                    : null}
                {live
                    ? header(t("bench.files.newFolder"), <FolderPlus className="size-3.5" />, () =>
                          add("folder", "")
                      )
                    : null}
                {live
                    ? header(t("bench.files.upload"), <Upload className="size-3.5" />, () =>
                          void pick("")
                      )
                    : null}
                {header(
                    t(dots ? "bench.files.hideDots" : "bench.files.showDots"),
                    dots ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />,
                    showDots
                )}
                {header(t("bench.files.collapse"), <ChevronsDownUp className="size-3.5" />, () =>
                    setOpen(new Set())
                )}
                {header(t("code.pane.refresh"), <RefreshCw className="size-3.5" />, () => {
                    void read();
                    unlisted.reload();
                    void refreshGit(sessionId);
                })}
            </div>
            {uploading ? (
                <p role="status" className="shrink-0 px-3 pb-2 text-xs text-muted-foreground">
                    {t("bench.files.uploading", uploading)}
                </p>
            ) : null}
            {steps.length > 0 ? (
                <div
                    role="status"
                    className="mx-2 mb-2 flex shrink-0 items-center gap-2 rounded-lg bg-muted ps-3 text-xs"
                >
                    <span className="min-w-0 flex-1 truncate">{steps.at(-1)!.said}</span>
                    <ui.Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 [@media(pointer:coarse)]:h-11"
                        onClick={undo}
                    >
                        <Undo2 className="size-3.5" />
                        {t("bench.files.undo")}
                    </ui.Button>
                </div>
            ) : null}
            {problem ? (
                <p role="alert" className="shrink-0 px-3 pb-2 text-xs text-danger-ink">
                    {problem}
                </p>
            ) : null}
            <div
                ref={scroller}
                role="tree"
                tabIndex={0}
                aria-label={t("code.pane.files")}
                aria-activedescendant={cursor ? `file-${cursor}` : undefined}
                onKeyDown={onKey}
                onDragLeave={() => setOver(null)}
                {...dropsOn("")}
                className={ui.cn(
                    "min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                    over === "" && "bg-foreground/[0.04]"
                )}
            >
                {paths === null ? (
                    failed ? (
                        <p role="alert" className="p-2 text-[0.8125rem] text-muted-foreground">
                            {t("code.pane.filesFailed")}
                        </p>
                    ) : (
                        <div className="space-y-1.5 p-1" aria-busy>
                            {[70, 50, 85, 60, 40, 75].map((width) => (
                                <ui.Skeleton
                                    key={width}
                                    className="h-4"
                                    style={{ width: `${width}%` }}
                                />
                            ))}
                        </div>
                    )
                ) : rows.length === 0 && at < 0 ? (
                    <p className="p-2 text-[0.8125rem] text-muted-foreground">
                        {t(query ? "code.pane.noMatch" : "code.pane.empty")}
                    </p>
                ) : (
                    <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
                        {virtual.getVirtualItems().map((item) => {
                            const place = { transform: `translateY(${item.start}px)` };
                            if (item.index === at) {
                                const depth = (rows[at - 1]?.depth ?? -1) + 1;
                                return (
                                    <div
                                        key="new"
                                        className="absolute inset-x-0 top-0 flex h-6 items-center pe-1"
                                        style={{ ...place, paddingInlineStart: 4 + depth * 12 }}
                                    >
                                        <NameField
                                            label={t(
                                                naming?.kind === "folder"
                                                    ? "bench.files.newFolder"
                                                    : "bench.files.newFile"
                                            )}
                                            value=""
                                            onDone={(typed) => void name(typed)}
                                        />
                                    </div>
                                );
                            }
                            const row =
                                rows[at >= 0 && item.index > at ? item.index - 1 : item.index]!;
                            const within = query.trim()
                                ? row.path.slice(0, -row.name.length - 1)
                                : "";
                            const mark = marks.files.get(row.path);
                            const tone = row.folder ? marks.folders.get(row.path) : mark?.tone;
                            const parent = row.folder ? row.path : folderOf(row.path);
                            const renaming = naming?.kind === "rename" && naming.path === row.path;
                            // Another repository's files are read here and changed by the agent.
                            const changeable = live && !row.path.startsWith(EXTRA_MARK);
                            const line = (
                                <div
                                    id={`file-${row.path}`}
                                    role="treeitem"
                                    aria-level={row.depth + 1}
                                    aria-expanded={row.folder ? row.open : undefined}
                                    aria-selected={row.path === active}
                                    title={renaming ? undefined : shownPath(row.path)}
                                    draggable={changeable && !renaming}
                                    onDragStart={(event) => {
                                        event.dataTransfer.setData(DRAGGED, row.path);
                                        event.dataTransfer.effectAllowed = "move";
                                    }}
                                    {...dropsOn(parent)}
                                    onContextMenu={() => setCursor(row.path)}
                                    onClick={() => (renaming ? undefined : press(row, false))}
                                    onDoubleClick={() => {
                                        if (!row.folder && !renaming)
                                            onOpen(row.path, { keep: true });
                                    }}
                                    className={ui.cn(
                                        "absolute inset-x-0 top-0 flex h-6 cursor-pointer select-none items-center gap-1 rounded-md pe-2 text-[0.8125rem] text-foreground hover:bg-foreground/[0.06]",
                                        row.path === active && "bg-foreground/10",
                                        row.path === cursor && "ring-1 ring-inset ring-ring/60",
                                        over && over === parent && "bg-primary/15"
                                    )}
                                    style={{ ...place, paddingInlineStart: 4 + row.depth * 12 }}
                                >
                                    {row.folder ? (
                                        <ChevronRight
                                            className={ui.cn(
                                                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                                                row.open && "rotate-90"
                                            )}
                                        />
                                    ) : (
                                        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                                    )}
                                    {renaming ? (
                                        <NameField
                                            label={t("bench.files.rename")}
                                            value={row.path.slice(row.path.lastIndexOf("/") + 1)}
                                            onDone={(typed) => void name(typed)}
                                        />
                                    ) : (
                                        <span
                                            className={ui.cn(
                                                "max-w-full truncate",
                                                within && "shrink-0",
                                                unlisted.isIgnored(row.path) && "text-muted-foreground",
                                                tone && gitView.TONE_TEXT[tone]
                                            )}
                                        >
                                            {shownPath(row.name)}
                                        </span>
                                    )}
                                    {within ? (
                                        <span className="min-w-0 truncate text-[0.6875rem] text-muted-foreground">
                                            {shownPath(within)}
                                        </span>
                                    ) : null}
                                    {unlisted.links.has(row.path) && !renaming ? (
                                        <CornerUpRight
                                            role="img"
                                            aria-label={t("bench.files.linked")}
                                            className="size-3 shrink-0 text-muted-foreground"
                                        />
                                    ) : null}
                                    {mark && !renaming ? (
                                        <span
                                            className={ui.cn(
                                                "ms-auto shrink-0 ps-1 font-mono text-[0.6875rem]",
                                                gitView.TONE_TEXT[mark.tone]
                                            )}
                                        >
                                            {mark.letter}
                                        </span>
                                    ) : null}
                                </div>
                            );
                            return (
                                <RowMenu
                                    key={item.key}
                                    row={row}
                                    live={changeable}
                                    onOpen={(beside) => onOpen(row.path, { keep: true, beside })}
                                    onNew={(kind) => add(kind, parent)}
                                    onRename={() => setNaming({ kind: "rename", path: row.path })}
                                    onDuplicate={() => duplicate(row)}
                                    onUpload={() => void pick(parent)}
                                    download={`${rawUrl(sessionId, row.path)}&download=1`}
                                    onAddToChat={() => {
                                        // Its thread may be closed: opened, it takes the next one.
                                        const lines = { path: row.path, from: 0, to: 0, text: "" };
                                        if (!pickForSession(sessionId, { lines }))
                                            pane?.open({ kind: "session", sessionId }, { beside: true });
                                    }}
                                    onDelete={() => void remove(row)}
                                >
                                    {line}
                                </RowMenu>
                            );
                        })}
                    </div>
                )}
            </div>
            {list?.kind === "files" && list.truncated ? (
                <p className="shrink-0 px-3 py-1.5 text-[0.6875rem] text-muted-foreground">
                    {t("bench.dock.truncated", { count: list.paths.length })}
                </p>
            ) : null}
        </div>
    );
}

/** The field a file is named in: Enter or leaving it takes the name, Escape
 *  leaves things as they were. */
function NameField({
    label,
    value,
    onDone
}: {
    label: string;
    value: string;
    onDone: (typed: string) => void;
}) {
    const done = useRef(false);
    const finish = (typed: string) => {
        if (done.current) return;
        done.current = true;
        onDone(typed === value ? "" : typed);
    };
    return (
        <input
            autoFocus
            defaultValue={value}
            maxLength={255}
            aria-label={label}
            placeholder={label}
            spellCheck={false}
            onFocus={(event) => {
                const dot = value.lastIndexOf(".");
                event.currentTarget.setSelectionRange(0, dot > 0 ? dot : value.length);
            }}
            onClick={(event) => event.stopPropagation()}
            onBlur={(event) => finish(event.currentTarget.value)}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                    finish(event.currentTarget.value);
                if (event.key === "Escape") finish(value);
            }}
            className="h-5 w-full min-w-0 rounded bg-background px-1 text-[0.8125rem] text-foreground outline-none ring-1 ring-inset ring-ring"
        />
    );
}

const DOTS_KEY = "polar-files-dots";

function RowMenu({
    row,
    live,
    onOpen,
    onNew,
    onRename,
    onDuplicate,
    onUpload,
    onDelete,
    download,
    onAddToChat,
    children
}: {
    row: tree.TreeRow;
    /** Off, the files can be read and not changed. */
    live: boolean;
    onOpen: (beside: boolean) => void;
    onNew: (kind: "file" | "folder") => void;
    onRename: () => void;
    onDuplicate: () => void;
    onUpload: () => void;
    onDelete: () => void;
    /** Where a file is read from to be saved. */
    download: string;
    onAddToChat: () => void;
    children: ReactNode;
}) {
    const t = useTranslations("polar");
    // A field drawn by the menu takes the focus the closing menu gives back.
    const names = useRef<(() => void) | null>(null);
    const naming = (then: () => void) => () => {
        names.current = then;
    };
    const copy = (text: string) => void copyText(text);
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>{children}</ui.ContextMenuTrigger>
            <ui.ContextMenuContent
                className="min-w-52"
                onCloseAutoFocus={(event) => {
                    if (!names.current) return;
                    event.preventDefault();
                    names.current();
                    names.current = null;
                }}
            >
                {row.folder ? null : (
                    <>
                        <ui.ContextMenuItem onSelect={() => onOpen(false)}>
                            <FileCode2 />
                            {t("bench.files.open")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem onSelect={() => onOpen(true)}>
                            <Columns2 />
                            {t("bench.openBeside")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuSeparator />
                    </>
                )}
                {live ? (
                    <>
                        <ui.ContextMenuItem onSelect={naming(() => onNew("file"))}>
                            <FilePlus2 />
                            {t("bench.files.newFile")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem onSelect={naming(() => onNew("folder"))}>
                            <FolderPlus />
                            {t("bench.files.newFolder")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem onSelect={onUpload}>
                            <Upload />
                            {t("bench.files.upload")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuSeparator />
                    </>
                ) : null}
                <ui.ContextMenuItem onSelect={() => copy(row.path)}>
                    <Copy />
                    {t("bench.editor.copyPath")}
                </ui.ContextMenuItem>
                {row.folder ? null : (
                    <>
                        <ui.ContextMenuItem onSelect={onAddToChat}>
                            <MessageSquarePlus />
                            {t("bench.editor.addToChat")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem asChild>
                            <a href={download} download>
                                <Download />
                                {t("bench.viewer.download")}
                            </a>
                        </ui.ContextMenuItem>
                    </>
                )}
                {live ? (
                    <>
                        <ui.ContextMenuItem onSelect={onDuplicate}>
                            <CopyPlus />
                            {t("bench.files.duplicate")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem onSelect={naming(onRename)}>
                            <Pencil />
                            {t("bench.files.rename")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuSeparator />
                        <ui.ContextMenuItem onSelect={onDelete} className="text-danger-ink">
                            <Trash2 />
                            {t("bench.files.delete")}
                        </ui.ContextMenuItem>
                    </>
                ) : null}
            </ui.ContextMenuContent>
        </ui.ContextMenu>
    );
}
