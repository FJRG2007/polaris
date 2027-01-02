"use client";

/**
 * One board: its document, its change, what happened to it, and the code a
 * press opened beside it. The version is asked every few seconds while the tab
 * is looked at, so a board is read while it is written.
 */

import { useDisplayFormat } from "@/components/display-format";
import { PAGE_TITLE } from "@/lib/polar/page-column";
import { writeClipboardText } from "@polaris/ui/clipboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
import { parseAnchor } from "@/lib/review-boards/anchors";
import type { BoardView } from "@/lib/review-boards/store";
import { ShareDialog } from "@/components/access/share-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { coverage, definitionsOf } from "@/lib/review-boards/present";
import { Bug, Pencil, Settings2, Share2, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { outlineOf, searchBlocks, walk } from "@/lib/review-boards/document";
import { Button, Dialog, DialogContent, DialogTitle, Input, Textarea, cn, useResetOnOpen } from "@polaris/ui";
import {
    boardSourcesAction,
    deleteBoardAction,
    readBoardAction,
    renameBoardAction,
    diffFilesAction,
    reportBoardAction,
    setViewedAction
} from "@/app/(app)/polar/reviews/actions";
import { guestBoardAction, guestDiffAction, guestSourcesAction } from "@/app/k/[[...path]]/review-guest-actions";
import { DiffView } from "./diff-view";
import { SourceExcerpt } from "./excerpt";
import { BoardBlock } from "./board-blocks";
import { BoardContext } from "./board-context";
import { DiffSettingsDialog } from "./diff-settings";

const TABS = ["board", "diff", "activity", "decisions"] as const;
type Tab = (typeof TABS)[number];
const POLL_MS = 3000;

type Sides = { base: string | null; head: string | null };

export function BoardScreen({ initial, guest = null }: { initial: BoardView; guest?: string | null }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const router = useRouter();
    const [confirm, confirmDialog] = useConfirm();
    const [board, setBoard] = useState(initial);
    const [viewed, setViewedKeys] = useState<ReadonlySet<string>>(new Set(initial.viewed));
    const [tab, setTab] = useState<Tab>(initial.blocks.length || !initial.files.length ? "board" : "diff");
    const [query, setQuery] = useState("");
    const [source, setSource] = useState<string | null>(null);
    const [name, setName] = useState<string | null>(null);
    const [found, setFound] = useState<{ path: string; line: number; text: string }[] | null>(null);
    const [dialog, setDialog] = useState<"share" | "settings" | "rename" | "bug" | null>(null);
    const [text, setText] = useState("");
    useResetOnOpen(dialog === "rename" || dialog === "bug", () =>
        setText(dialog === "rename" ? board.title : "")
    );
    const [note, setNote] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    const [diffEpoch, setDiffEpoch] = useState(0);
    const files = useRef(new Map<string, Promise<Sides | null>>());

    const reload = useCallback(async () => {
        const next = guest ? await guestBoardAction(guest, initial.id) : await readBoardAction(initial.id);
        if (!next) return setGone(true);
        files.current.clear();
        setBoard(next);
        setViewedKeys(new Set(next.viewed));
    }, [initial.id, guest]);

    const version = board.version;
    useEffect(() => {
        const timer = setInterval(async () => {
            if (document.hidden) return;
            const link = guest ? `?k=${encodeURIComponent(guest)}` : "";
            const answer = await fetch(`/api/review-boards/${initial.id}/version${link}`, { cache: "no-store" }).catch(
                () => null
            );
            if (answer?.status === 404) return setGone(true);
            const body = (await answer?.json().catch(() => null)) as { version?: number } | null;
            if (body?.version && body.version !== version) await reload();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [initial.id, guest, version, reload]);

    const sources = useCallback(
        (paths: string[]) =>
            guest ? guestSourcesAction(guest, initial.id, paths) : boardSourcesAction(initial.id, paths),
        [initial.id, guest]
    );
    const loadDiff = useCallback(
        (paths: string[]) => (guest ? guestDiffAction(guest, initial.id, paths) : diffFilesAction(initial.id, paths)),
        [initial.id, guest]
    );
    const boardHref = useCallback(
        (id: string) => (guest ? `/k/${guest}?board=${id}` : `/polar/reviews/${id}`),
        [guest]
    );

    const loadFile = useCallback(
        (path: string) => {
            let asked = files.current.get(path);
            if (!asked) {
                asked = sources([path]).then((list) => list[0] ?? null);
                files.current.set(path, asked);
                asked.catch(() => files.current.delete(path));
            }
            return asked;
        },
        [sources]
    );

    const setViewed = useCallback(
        (key: string, value: boolean) => {
            const apply = (on: boolean) =>
                setViewedKeys((now) => {
                    const next = new Set(now);
                    if (on) next.add(key);
                    else next.delete(key);
                    return next;
                });
            apply(value);
            void setViewedAction(initial.id, key, value).then((result) => {
                if (!result.ok) apply(!value);
            });
        },
        [initial.id]
    );

    const context = useMemo(
        () => ({ board, openSource: setSource, loadFile, loadDiff, guest, boardHref, viewed, setViewed }),
        [board, loadFile, loadDiff, guest, boardHref, viewed, setViewed]
    );

    const define = async (symbol: string) => {
        setName(symbol);
        setFound(null);
        const paths = board.files.slice(0, 100).map((file) => file.path);
        const list = await sources(paths);
        setFound(definitionsOf(symbol, list.map((file) => ({ path: file.path, text: file.head ?? "" }))));
    };

    const outline = useMemo(() => outlineOf(board.blocks), [board.blocks]);
    const matches = useMemo(() => (query.trim() ? searchBlocks(board.blocks, query) : null), [board.blocks, query]);
    const all = useMemo(() => [...walk(board.blocks)], [board.blocks]);
    const seen = coverage(
        all.filter((block) => !["section", "callout", "divider"].includes(block.type)).map((block) => block.id!),
        board.files,
        [...viewed]
    );

    if (gone) return <p className="p-6 text-sm text-muted-foreground">{t("reviews.gone")}</p>;

    return (
        <BoardContext.Provider value={context}>
            <div className="flex flex-col gap-3">
                <header className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-[1_1_16rem]">
                        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                            {guest ? null : (
                                <Link href="/polar/reviews" prefetch={false} className="underline">
                                    {t("reviews.back")}
                                </Link>
                            )}
                            {board.parentId ? (
                                <Link href={boardHref(board.parentId)} prefetch={false} className="underline">
                                    {t("reviews.parent")}
                                </Link>
                            ) : null}
                            {board.repository ? (
                                <span className="truncate">
                                    {board.repository}
                                    {board.prNumber ? `#${board.prNumber}` : board.branch ? ` ${board.branch}` : ""}
                                </span>
                            ) : null}
                        </div>
                        <h1 className={`truncate ${PAGE_TITLE}`} title={board.title}>
                            {board.title}
                        </h1>
                        <p className={cn("text-xs text-muted-foreground", guest && "hidden")}>
                            {t("reviews.coverage", {
                                blocks: seen.blocks[0],
                                allBlocks: seen.blocks[1],
                                files: seen.files[0],
                                allFiles: seen.files[1]
                            })}
                        </p>
                    </div>
                    <div className={cn("flex flex-wrap gap-1", guest && "hidden")}>
                        {board.mine ? (
                            <>
                                <Button size="sm" variant="outline" onClick={() => setDialog("share")}>
                                    <Share2 /> {t("reviews.share")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("reviews.rename")}
                                    title={t("reviews.rename")}
                                    onClick={() => setDialog("rename")}
                                >
                                    <Pencil />
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("reviews.delete")}
                                    title={t("reviews.delete")}
                                    onClick={async () => {
                                        const yes = await confirm({
                                            title: t("reviews.deleteTitle"),
                                            description: t("reviews.deleteBody"),
                                            confirmLabel: t("reviews.delete"),
                                            danger: true
                                        });
                                        if (!yes) return;
                                        const result = await deleteBoardAction(board.id);
                                        if (result.ok) router.push("/polar/reviews");
                                        else setNote(result.error);
                                    }}
                                >
                                    <Trash2 />
                                </Button>
                            </>
                        ) : null}
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("reviews.settings.open")}
                            title={t("reviews.settings.open")}
                            onClick={() => setDialog("settings")}
                        >
                            <Settings2 />
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("reviews.bug.button")}
                            title={t("reviews.bug.button")}
                            onClick={() => setDialog("bug")}
                        >
                            <Bug />
                        </Button>
                    </div>
                </header>
                {note ? (
                    <p role="status" className="text-sm text-muted-foreground">
                        {note}
                    </p>
                ) : null}
                <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-border">
                    {TABS.filter((item) => !guest || item !== "activity").map((item) => (
                        <button
                            key={item}
                            type="button"
                            role="tab"
                            aria-selected={tab === item}
                            onClick={() => setTab(item)}
                            className={cn(
                                "shrink-0 border-b-2 border-transparent px-3 py-1.5 text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                tab === item && "border-primary text-foreground"
                            )}
                        >
                            {t(`reviews.tabs.${item}`)}
                        </button>
                    ))}
                </div>
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                    {tab === "board" && board.blocks.length ? (
                        <aside className="flex flex-col gap-2 lg:sticky lg:top-16 lg:w-52 lg:shrink-0">
                            <Input
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                aria-label={t("reviews.search")}
                                placeholder={t("reviews.search")}
                            />
                            {outline.length ? (
                                <nav aria-label={t("reviews.outline")} className="max-h-[50dvh] overflow-y-auto overscroll-contain text-xs">
                                    {outline.map((item) => (
                                        <a
                                            key={item.anchor}
                                            href={`#${item.anchor}`}
                                            className="block truncate py-0.5 text-muted-foreground hover:text-foreground"
                                            style={{ paddingLeft: `${item.depth * 0.6}rem` }}
                                            title={item.title}
                                        >
                                            {item.title}
                                        </a>
                                    ))}
                                </nav>
                            ) : null}
                        </aside>
                    ) : null}
                    <main className="min-w-0 flex-1 space-y-4">
                        {board.children.length && tab === "board" ? (
                            <ol className="list-decimal space-y-1 ps-5 text-sm">
                                {board.children.map((child) => (
                                    <li key={child.id}>
                                        <Link href={boardHref(child.id)} prefetch={false} className="underline">
                                            {child.title || t("reviews.untitled")}
                                        </Link>
                                    </li>
                                ))}
                            </ol>
                        ) : null}
                        {tab === "board" ? (
                            matches ? (
                                matches.length ? (
                                    matches.map((id) => (
                                        <BoardBlock key={id} block={all.find((block) => block.id === id)!} outline={outline} />
                                    ))
                                ) : (
                                    <p className="text-sm text-muted-foreground">{t("reviews.noMatches")}</p>
                                )
                            ) : board.blocks.length ? (
                                board.blocks.map((block) => <BoardBlock key={block.id} block={block} outline={outline} />)
                            ) : (
                                <div className="space-y-2">
                                    <p className="text-sm text-muted-foreground">{t("reviews.writing")}</p>
                                    {board.mine ? (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() =>
                                                void writeClipboardText(t("reviews.ask.prompt", { id: board.id }))
                                                    .then(() => setNote(t("reviews.ask.copied")))
                                                    .catch(() => setNote(t("reviews.failed")))
                                            }
                                        >
                                            {t("reviews.ask.button")}
                                        </Button>
                                    ) : null}
                                </div>
                            )
                        ) : tab === "diff" ? (
                            <DiffView key={diffEpoch} onName={(symbol) => void define(symbol)} />
                        ) : tab === "activity" ? (
                            <ul className="space-y-1 text-sm">
                                {board.events.map((event) => {
                                    const who = event.actor ?? t("reviews.activity.someone");
                                    return (
                                        <li key={event.id} className="flex flex-wrap justify-between gap-2">
                                            <span className="min-w-0">
                                                <span className="font-medium">
                                                    {event.byAgent ? t("reviews.activity.agent", { name: who }) : who}
                                                </span>{" "}
                                                {t(`reviews.activity.${event.action as "edited"}`)}
                                                {event.detail ? (
                                                    <span className="text-muted-foreground"> ({event.detail})</span>
                                                ) : null}
                                            </span>
                                            <time className="text-xs text-muted-foreground" suppressHydrationWarning>
                                                {display.dateTime(event.createdAt)}
                                            </time>
                                        </li>
                                    );
                                })}
                            </ul>
                        ) : board.decisions.length ? (
                            <div className="grid gap-4 md:grid-cols-2">
                                {(["requirement", "decision"] as const).map((kind) => (
                                    <section key={kind} className="space-y-2">
                                        <h2 className="text-sm font-semibold">{t(`reviews.decisions.${kind}`)}</h2>
                                        {board.decisions
                                            .filter((item) => item.kind === kind)
                                            .map((item, index) => (
                                                <div key={index} className="rounded-md border border-border p-2 text-sm">
                                                    <p>{item.text}</p>
                                                    {item.reason ? <p className="text-xs text-muted-foreground">{item.reason}</p> : null}
                                                    {item.traceId ? (
                                                        <Link
                                                            href={`/polar?session=${encodeURIComponent(item.traceId)}`}
                                                            prefetch={false}
                                                            className="text-xs underline"
                                                        >
                                                            {t("reviews.quote.open")}
                                                        </Link>
                                                    ) : null}
                                                </div>
                                            ))}
                                    </section>
                                ))}
                            </div>
                        ) : (
                            <p className="text-sm text-muted-foreground">{t("reviews.decisions.none")}</p>
                        )}
                    </main>
                    {source || name ? (
                        <aside
                            aria-label={t("reviews.code.title")}
                            className="fixed inset-x-0 bottom-0 z-30 max-h-[65dvh] overflow-auto overscroll-contain border-t border-border bg-background p-2 lg:sticky lg:inset-auto lg:top-16 lg:z-auto lg:max-h-[80dvh] lg:w-[40%] lg:shrink-0 lg:border-t-0"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <p className="min-w-0 truncate text-xs text-muted-foreground">{t("reviews.code.hint")}</p>
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    aria-label={t("reviews.close")}
                                    onClick={() => {
                                        setSource(null);
                                        setName(null);
                                    }}
                                >
                                    <X />
                                </Button>
                            </div>
                            {name ? (
                                <div className="mb-2 text-xs">
                                    <p className="font-medium">
                                        {found && !found.length
                                            ? t("reviews.code.noDefinition", { name })
                                            : t("reviews.code.define", { name })}
                                    </p>
                                    {found?.map((item) => (
                                        <button
                                            key={`${item.path}:${item.line}`}
                                            type="button"
                                            onClick={() => {
                                                setSource(`head/${item.path}#L${item.line}`);
                                                setName(null);
                                            }}
                                            className="block w-full truncate rounded px-1 text-start font-mono hover:bg-card-hover"
                                        >
                                            {item.path}:{item.line} {item.text}
                                        </button>
                                    ))}
                                </div>
                            ) : null}
                            {source && parseAnchor(source) ? (
                                <SourceExcerpt key={source} anchor={source} around={15} onName={(symbol) => void define(symbol)} />
                            ) : null}
                        </aside>
                    ) : null}
                </div>
            </div>

            {confirmDialog}
            {dialog === "share" ? (
                <ShareDialog
                    open
                    onOpenChange={(open) => (open ? null : setDialog(null))}
                    subject="polar.board"
                    subjectId={board.id}
                    name={board.title}
                />
            ) : null}
            {dialog === "settings" ? (
                <DiffSettingsDialog onClose={() => setDialog(null)} onSaved={() => setDiffEpoch((n) => n + 1)} />
            ) : null}
            {dialog === "rename" || dialog === "bug" ? (
                <Dialog open onOpenChange={(open) => (open ? null : setDialog(null))}>
                    <DialogContent>
                        <DialogTitle>{dialog === "bug" ? t("reviews.bug.title") : t("reviews.rename")}</DialogTitle>
                        <form
                            className="flex flex-col gap-3"
                            onSubmit={async (event) => {
                                event.preventDefault();
                                if (!text.trim()) return;
                                const bug = dialog === "bug";
                                const result = bug
                                    ? await reportBoardAction(board.id, text)
                                    : await renameBoardAction(board.id, text);
                                setDialog(null);
                                setNote(result.ok ? (bug ? t("reviews.bug.sent") : null) : result.error);
                                if (result.ok && !bug) await reload();
                            }}
                        >
                            {dialog === "bug" ? (
                                <Textarea
                                    value={text}
                                    onChange={(event) => setText(event.target.value)}
                                    aria-label={t("reviews.bug.what")}
                                    placeholder={t("reviews.bug.what")}
                                    rows={5}
                                    maxLength={4000}
                                />
                            ) : (
                                <Input
                                    value={text}
                                    onChange={(event) => setText(event.target.value)}
                                    aria-label={t("reviews.name")}
                                    maxLength={200}
                                />
                            )}
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button type="button" variant="ghost" onClick={() => setDialog(null)}>
                                    {t("reviews.cancel")}
                                </Button>
                                <Button type="submit" disabled={!text.trim()}>
                                    {dialog === "bug" ? t("reviews.bug.send") : t("reviews.save")}
                                </Button>
                            </div>
                        </form>
                    </DialogContent>
                </Dialog>
            ) : null}
        </BoardContext.Provider>
    );
}
