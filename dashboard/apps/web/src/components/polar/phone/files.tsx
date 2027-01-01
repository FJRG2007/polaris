"use client";

/**
 * A session's files on a phone: one folder at a time, a search by name or by
 * what is inside, the editor full width, and new, rename and delete from each
 * row. The same routes and editor as the workbench's explorer.
 */

import * as ui from "@polaris/ui";
import { PhoneSheet, SheetItem } from "./sheet";
import { usePolarPane } from "@/components/polar/workbench/pane";
import { copyText } from "@/lib/context-menu/editing";
import * as tree from "@/lib/polar/workbench/file-tree";
import { useConfirm } from "@/components/confirm-dialog";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import type { FilesAnswer } from "@/lib/agents/session-files";
import type { FoundFile } from "@/lib/agents/checkout-search";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { FileEditor, saveDraft } from "@/components/polar/workbench/file-editor";
import * as checkout from "@/components/agents/sessions/checkout-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ArrowLeft,
    ChevronRight,
    Copy,
    Ellipsis,
    FileCode2,
    FilePlus2,
    Folder,
    FolderPlus,
    Pencil,
    Plus,
    Save,
    Search,
    Trash2
} from "lucide-react";

const FILES_MS = 20_000;
/** Rows drawn at once; search finds the rest. */
const ROWS = 200;
const ICON =
    "grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-5";

type Naming = { readonly kind: "file" | "folder" } | { readonly kind: "rename"; readonly path: string };

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

export function PhoneFiles({ sessionId, live, stamp }: { sessionId: string; live: boolean; stamp: string }) {
    const t = useTranslations("polar");
    const [list, setList] = useState<FilesAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [folder, setFolder] = useState("");
    const [query, setQuery] = useState("");
    const [inText, setInText] = useState(false);
    const [found, setFound] = useState<readonly FoundFile[] | null | "failed">(null);
    const [open, setOpen] = useState<string | null>(null);
    const [menu, setMenu] = useState<tree.TreeRow | null>(null);
    const [adding, setAdding] = useState(false);
    const [naming, setNaming] = useState<Naming | null>(null);
    const [name, setName] = useState("");
    const [made, setMade] = useState<readonly string[]>([]);
    const [shown, setShown] = useState(ROWS);
    const [problem, setProblem] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();
    const turn = useRef(0);
    // In the workbench the editor's buttons are on the header; elsewhere it has none.
    const pane = usePolarPane();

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
        const timer = window.setInterval(() => {
            if (live && document.visibilityState === "visible") void read(controller.signal);
        }, FILES_MS);
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live, stamp]);

    const searching = inText && query.trim().length >= 2;
    useEffect(() => {
        setFound(null);
        if (!searching) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void checkout
                .searchFiles(
                    sessionId,
                    { text: query.trim(), where: "", matchCase: false, word: false, regexp: false },
                    controller.signal
                )
                .then((answer) => setFound("files" in answer ? answer.files : "failed"))
                .catch(() => {
                    if (!controller.signal.aborted) setFound("failed");
                });
        }, 400);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [sessionId, query, searching]);

    const paths = list?.kind === "files" ? list.paths : null;
    const root = useMemo(() => tree.treeOf(paths ?? [], made), [paths, made]);
    // One folder's own rows: everything above it open, nothing else.
    const rows = useMemo(() => {
        if (query.trim()) return inText ? [] : tree.searchFiles(paths ?? [], query, ROWS);
        const parts = folder.split("/").filter(Boolean);
        let at: ReturnType<typeof tree.treeOf> | undefined = root;
        for (const part of parts) at = at?.folders.get(part);
        const prefix = folder ? `${folder}/` : "";
        return tree
            .treeRows(at ?? root, new Set())
            .map((row) => ({ ...row, path: at ? prefix + row.path : row.path }));
    }, [root, folder, query, inText, paths]);

    const go = (to: string) => {
        setFolder(to);
        setQuery("");
        setShown(ROWS);
    };
    /** Asks for the change, then reads the files again whichever way it went. */
    const run = async (ask: () => Promise<checkout.StepAnswer>) => {
        setProblem(null);
        const answer = await ask().catch((): checkout.StepAnswer => ({ ok: false, problem: "offline" }));
        if (!answer.ok) {
            // For a file that must be new, "changed" is that there is one.
            const why = answer.problem === "changed" ? "exists" : (answer.problem ?? "failed");
            setProblem(t(`bench.problem.${why}`));
        }
        await read();
        return answer.ok;
    };
    const submit = async () => {
        const what = naming;
        const clean = name.trim().replace(/^\/+|\/+$/g, "");
        setNaming(null);
        if (!what || !clean) return;
        if (what.kind === "rename") {
            const to = inside(folderOf(what.path), clean);
            if (to === what.path) return;
            if (await run(() => checkout.movePath(sessionId, { from: what.path, to, copy: false }))) {
                setMade((now) => now.map((each) => (each === what.path ? to : each)));
                drafts.setDraft(drafts.fileKey(sessionId, what.path), null);
            }
            return;
        }
        const path = inside(folder, clean);
        if (what.kind === "folder") {
            if (await run(() => checkout.makeFolder(sessionId, path))) setMade((now) => [...now, path]);
        } else if (await run(() => checkout.makeFile(sessionId, path))) setOpen(path);
    };
    const remove = async (row: tree.TreeRow) => {
        const ok = await confirm({
            title: t("bench.files.deleteTitle", { name: row.name }),
            description: t(row.folder ? "bench.files.deleteFolder" : "bench.files.deleteFile"),
            confirmLabel: t("bench.files.delete"),
            danger: true
        });
        if (!ok) return;
        if (!(await run(() => checkout.deletePaths(sessionId, [row.path])))) return;
        setMade((now) => now.filter((each) => each !== row.path && !each.startsWith(`${row.path}/`)));
        drafts.setDraft(drafts.fileKey(sessionId, row.path), null);
    };
    const ask = (next: Naming) => {
        setMenu(null);
        setAdding(false);
        setName(next.kind === "rename" ? next.path.slice(next.path.lastIndexOf("/") + 1) : "");
        setNaming(next);
    };

    if (list?.kind === "unavailable")
        return <ui.EmptyState icon={<Folder className="size-5" />} title={t("code.pane.filesUnavailable")} />;

    if (open !== null)
        return (
            <div className="flex h-full min-h-0 flex-col">
                {pane ? null : <SaveButton sessionId={sessionId} path={open} onProblem={setProblem} />}
                {problem ? (
                    <p role="alert" className="px-1 text-xs text-danger-ink">
                        {problem}
                    </p>
                ) : null}
                <button
                    type="button"
                    className="flex h-11 shrink-0 items-center gap-2 self-start rounded-lg pe-3 text-sm text-muted-foreground active:opacity-70"
                    onClick={() => {
                        setOpen(null);
                        void read();
                    }}
                >
                    <ArrowLeft className="size-5" />
                    {t("phone.files.back")}
                </button>
                <div className="flex min-h-0 flex-1 flex-col">
                    <FileEditor sessionId={sessionId} path={open} live={live} stamp={stamp} />
                </div>
            </div>
        );

    const title = naming ? t(naming.kind === "rename" ? "bench.files.rename" : naming.kind === "folder" ? "bench.files.newFolder" : "bench.files.newFile") : "";
    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            {confirmDialog}
            <div className="flex shrink-0 items-center gap-1">
                <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <ui.Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("code.pane.search")}
                        aria-label={t("code.pane.search")}
                        className="h-11 ps-9"
                    />
                </div>
                {live ? (
                    <button type="button" className={ICON} aria-label={t("phone.files.add")} onClick={() => setAdding(true)}>
                        <Plus />
                    </button>
                ) : null}
            </div>
            {query ? (
                <label className="flex min-h-11 shrink-0 items-center gap-3 px-1 text-sm">
                    <ui.Checkbox checked={inText} onChange={(event) => setInText(event.target.checked)} />
                    {t("phone.files.inText")}
                </label>
            ) : folder ? (
                <nav aria-label={t("phone.files.folder")} className="flex shrink-0 items-center gap-1">
                    <button type="button" className={ICON} aria-label={t("phone.files.up")} onClick={() => go(folderOf(folder))}>
                        <ArrowLeft />
                    </button>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={folder}>
                        {folder}
                    </span>
                </nav>
            ) : null}
            {problem ? (
                <p role="alert" className="shrink-0 px-1 text-xs text-danger-ink">
                    {problem}
                </p>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {paths === null ? (
                    failed ? (
                        <div className="space-y-2 p-2 text-sm text-muted-foreground">
                            <p role="alert">{t("code.pane.filesFailed")}</p>
                            <ui.Button variant="outline" className="h-11" onClick={() => void read()}>
                                {t("bench.editor.retry")}
                            </ui.Button>
                        </div>
                    ) : (
                        <div className="space-y-3 p-2" aria-busy>
                            {[70, 50, 85, 60, 40].map((width) => (
                                <ui.Skeleton key={width} className="h-6" style={{ width: `${width}%` }} />
                            ))}
                        </div>
                    )
                ) : searching ? (
                    found === null ? (
                        <p role="status" className="p-2 text-sm text-muted-foreground">
                            {t("phone.files.searching")}
                        </p>
                    ) : found === "failed" || found.length === 0 ? (
                        <p className="p-2 text-sm text-muted-foreground">
                            {t(found === "failed" ? "code.pane.filesFailed" : "code.pane.noMatch")}
                        </p>
                    ) : (
                        <ul>
                            {found.slice(0, ROWS).map((file) => (
                                <li key={file.path}>
                                    <button
                                        type="button"
                                        title={file.path}
                                        onClick={() => {
                                            if (file.lines[0])
                                                drafts.goToLine(drafts.fileKey(sessionId, file.path), file.lines[0].line);
                                            setOpen(file.path);
                                        }}
                                        className="block min-h-11 w-full rounded-lg px-2 py-1.5 text-start active:bg-foreground/10"
                                    >
                                        <span className="block truncate text-sm" title={file.path}>{file.path}</span>
                                        {file.lines.slice(0, 3).map((line) => (
                                            <span key={line.line} className="block truncate font-mono text-xs text-muted-foreground">
                                                {line.line}: {line.before}{line.match}{line.after}
                                            </span>
                                        ))}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )
                ) : rows.length === 0 ? (
                    <p className="p-2 text-sm text-muted-foreground">
                        {t(query ? (inText ? "phone.files.typeMore" : "code.pane.noMatch") : "code.pane.empty")}
                    </p>
                ) : (
                    <ul>
                        {rows.slice(0, shown).map((row) => (
                            <li key={row.path} className="flex items-center">
                                <button
                                    type="button"
                                    title={row.path}
                                    onClick={() => (row.folder ? go(row.path) : setOpen(row.path))}
                                    className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-start text-[0.9375rem] active:bg-foreground/10"
                                >
                                    {row.folder ? (
                                        <Folder className="size-5 shrink-0 text-muted-foreground" />
                                    ) : (
                                        <FileCode2 className="size-5 shrink-0 text-muted-foreground" />
                                    )}
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate" title={row.name}>{row.name}</span>
                                        {query.trim() && folderOf(row.path) ? (
                                            <span className="block truncate text-xs text-muted-foreground">{folderOf(row.path)}</span>
                                        ) : null}
                                    </span>
                                    {row.folder ? <ChevronRight className="size-4 shrink-0 text-muted-foreground" /> : null}
                                </button>
                                <button
                                    type="button"
                                    className={ICON}
                                    aria-label={t("phone.files.actionsFor", { name: row.name })}
                                    onClick={() => setMenu(row)}
                                >
                                    <Ellipsis />
                                </button>
                            </li>
                        ))}
                        {rows.length > shown ? (
                            <li>
                                <ui.Button variant="ghost" className="h-11 w-full" onClick={() => setShown(shown + ROWS)}>
                                    {t("bench.showMore", { count: rows.length - shown })}
                                </ui.Button>
                            </li>
                        ) : null}
                    </ul>
                )}
                {list?.kind === "files" && list.truncated ? (
                    <p className="px-2 py-1.5 text-xs text-muted-foreground">
                        {t("bench.dock.truncated", { count: list.paths.length })}
                    </p>
                ) : null}
            </div>
            <PhoneSheet open={adding} onClose={() => setAdding(false)} title={t("phone.files.add")}>
                <SheetItem icon={<FilePlus2 />} label={t("bench.files.newFile")} onClick={() => ask({ kind: "file" })} />
                <SheetItem icon={<FolderPlus />} label={t("bench.files.newFolder")} onClick={() => ask({ kind: "folder" })} />
            </PhoneSheet>
            <PhoneSheet open={menu !== null} onClose={() => setMenu(null)} title={menu?.name ?? ""}>
                {menu ? (
                    <>
                        <SheetItem
                            icon={<Copy />}
                            label={t("bench.editor.copyPath")}
                            onClick={() => {
                                void copyText(menu.path);
                                setMenu(null);
                            }}
                        />
                        {live ? (
                            <>
                                <SheetItem
                                    icon={<Pencil />}
                                    label={t("bench.files.rename")}
                                    onClick={() => ask({ kind: "rename", path: menu.path })}
                                />
                                <SheetItem
                                    icon={<Trash2 />}
                                    danger
                                    label={t("bench.files.delete")}
                                    onClick={() => {
                                        setMenu(null);
                                        void remove(menu);
                                    }}
                                />
                            </>
                        ) : null}
                    </>
                ) : null}
            </PhoneSheet>
            <PhoneSheet open={naming !== null} onClose={() => setNaming(null)} title={title}>
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <ui.Input
                        autoFocus
                        value={name}
                        maxLength={255}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-label={title}
                        className="h-11 font-mono"
                        onChange={(event) => setName(event.target.value)}
                    />
                    <ui.Button type="submit" className="h-11 w-full" disabled={!name.trim()}>
                        {t("phone.files.done")}
                    </ui.Button>
                </form>
            </PhoneSheet>
        </div>
    );
}

function SaveButton({
    sessionId,
    path,
    onProblem
}: {
    sessionId: string;
    path: string;
    onProblem: (problem: string | null) => void;
}) {
    const t = useTranslations("polar");
    const draft = drafts.useDraft(drafts.fileKey(sessionId, path));
    return (
        <ui.Button
            className="h-11 shrink-0 self-end"
            disabled={!draft}
            onClick={async () => {
                onProblem(null);
                const saved = await saveDraft(sessionId, path);
                if ("problem" in saved) onProblem(t(`bench.problem.${saved.problem}`));
            }}
        >
            <Save className="size-4" />
            {t("bench.editor.save")}
        </ui.Button>
    );
}
