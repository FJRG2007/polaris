"use client";

/** The files of a session's checkout as a folder tree, as the agent has them
 *  now. A press previews a file in a tab; a double press keeps it open. */

import * as ui from "@polaris/ui";
import * as tree from "@/lib/polar/workbench/file-tree";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { FilesAnswer } from "@/lib/agents/session-files";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { ChevronRight, FileCode2, FolderTree, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

const FILES_MS = 20_000;
const ROW_PX = 24;
const FOUND_MOST = 300;

export function FileExplorer({
    sessionId,
    live,
    active,
    onOpen
}: {
    sessionId: string;
    live: boolean;
    /** The file on screen, marked in the tree. */
    active: string | null;
    onOpen: (path: string, keep: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [list, setList] = useState<FilesAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const [cursor, setCursor] = useState<string | null>(null);
    const scroller = useRef<HTMLDivElement>(null);

    const read = useCallback(
        (signal?: AbortSignal) => {
            polls
                .sessionFiles(sessionId, signal)
                .then((result) => {
                    if (result?.answer) setList(result.answer);
                    setFailed(!result?.answer);
                })
                .catch(() => {
                    if (!signal?.aborted) setFailed(true);
                });
        },
        [sessionId]
    );
    useEffect(() => {
        const controller = new AbortController();
        read(controller.signal);
        const timer = live
            ? window.setInterval(() => {
                  if (document.visibilityState === "visible") read(controller.signal);
              }, FILES_MS)
            : undefined;
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live]);

    const paths = list?.kind === "files" ? list.paths : null;
    const root = useMemo(() => tree.treeOf(paths ?? []), [paths]);
    const rows = useMemo(
        () =>
            query.trim()
                ? tree.searchFiles(paths ?? [], query, FOUND_MOST)
                : tree.treeRows(root, open),
        [paths, root, open, query]
    );
    const virtual = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scroller.current,
        estimateSize: () => ROW_PX,
        overscan: 12,
        getItemKey: (index) => rows[index]!.path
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
        else onOpen(row.path, keep);
    };
    const onKey = (event: KeyboardEvent) => {
        const at = rows.findIndex((row) => row.path === cursor);
        const row = rows[at];
        const go = (to: number) => {
            const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
            if (!next) return;
            setCursor(next.path);
            virtual.scrollToIndex(rows.indexOf(next));
        };
        if (event.key === "ArrowDown") go(at + 1);
        else if (event.key === "ArrowUp") go(at - 1);
        else if (event.key === "Home") go(0);
        else if (event.key === "End") go(rows.length - 1);
        else if (event.key === "ArrowRight" && row?.folder) row.open ? go(at + 1) : toggle(row.path);
        else if (event.key === "ArrowLeft" && row) {
            if (row.folder && row.open) toggle(row.path);
            else {
                let parent = at - 1;
                while (parent >= 0 && rows[parent]!.depth >= row.depth) parent -= 1;
                go(parent);
            }
        } else if (event.key === "Enter" && row) press(row, true);
        else if (event.key === " " && row) press(row, false);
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
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-1 p-2">
                <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <ui.Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("code.pane.search")}
                        aria-label={t("code.pane.search")}
                        className="h-7 ps-7 text-[0.8125rem] [@media(pointer:coarse)]:h-11"
                    />
                </div>
                <ui.Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => read()}
                    aria-label={t("code.pane.refresh")}
                    title={t("code.pane.refresh")}
                >
                    <RefreshCw className="size-3.5" />
                </ui.Button>
            </div>
            <div
                ref={scroller}
                role="tree"
                tabIndex={0}
                aria-label={t("code.pane.files")}
                aria-activedescendant={cursor ? `file-${cursor}` : undefined}
                onKeyDown={onKey}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
                {paths === null ? (
                    failed ? (
                        <p role="alert" className="p-2 text-[0.8125rem] text-muted-foreground">
                            {t("code.pane.filesFailed")}
                        </p>
                    ) : (
                        <div className="space-y-1.5 p-1" aria-busy>
                            {[70, 50, 85, 60, 40, 75].map((width) => (
                                <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
                            ))}
                        </div>
                    )
                ) : rows.length === 0 ? (
                    <p className="p-2 text-[0.8125rem] text-muted-foreground">
                        {t(query ? "code.pane.noMatch" : "code.pane.empty")}
                    </p>
                ) : (
                    <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
                        {virtual.getVirtualItems().map((item) => {
                            const row = rows[item.index]!;
                            const within = query.trim()
                                ? row.path.slice(0, -row.name.length - 1)
                                : "";
                            return (
                                <div
                                    key={item.key}
                                    id={`file-${row.path}`}
                                    role="treeitem"
                                    aria-level={row.depth + 1}
                                    aria-expanded={row.folder ? row.open : undefined}
                                    aria-selected={row.path === active}
                                    title={row.path}
                                    onClick={() => press(row, false)}
                                    onDoubleClick={() => {
                                        if (!row.folder) onOpen(row.path, true);
                                    }}
                                    className={ui.cn(
                                        "absolute inset-x-0 top-0 flex h-6 cursor-pointer select-none items-center gap-1 rounded-md pe-2 text-[0.8125rem] text-foreground hover:bg-foreground/[0.06]",
                                        row.path === active && "bg-foreground/10",
                                        row.path === cursor && "ring-1 ring-inset ring-ring/60"
                                    )}
                                    style={{
                                        transform: `translateY(${item.start}px)`,
                                        paddingInlineStart: 4 + row.depth * 12
                                    }}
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
                                    <span className="shrink-0 truncate max-w-full" title={row.name}>{row.name}</span>
                                    {within ? (
                                        <span className="min-w-0 truncate text-[0.6875rem] text-muted-foreground">
                                            {within}
                                        </span>
                                    ) : null}
                                </div>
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
