"use client";

/**
 * A file of a session's checkout seen as what it is: the viewers Drive uses,
 * fed the session's bytes, and a rendered preview for text that renders.
 */

import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { clock } from "@/lib/polar/workbench/file-kind";
import { TOUCH_TARGET } from "@/components/use-phone";
import { pickForSession } from "./pane";
import { useZoomPan } from "@polaris/ui/use-zoom-pan";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronLeft, ChevronRight, Copy, Download, FileCode2, RotateCw } from "lucide-react";
import { usePolarPane } from "./pane";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { CodeView } from "@/components/json-view";
import { SelectionQuote } from "@/components/polar/selection-quote";
import { sanitizeDocHtml } from "@/app/(app)/drive/viewer/doc-html";
import { Diagram } from "@/components/rich-text/document-blocks";
import { HTML_SANDBOX, htmlDocument, markdownParts } from "@/lib/polar/workbench/rendered";
import { asCommas, siblingImages, type Delimiter } from "@/lib/polar/workbench/rendered";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { renderMarkdown } from "@/app/(app)/drive/viewer/markdown-render";
import type { ByteView, PreviewView } from "@/lib/polar/workbench/file-kind";
import { parseNotebook, type Cell, type Output } from "@/lib/polar/workbench/notebook";
import { MarkdownContent, MARKDOWN_PROSE } from "@/app/(app)/drive/viewer/markdown-content";

const Waiting = () => <ui.Skeleton className="m-3 h-40" />;
const MediaView = dynamic(
    () => import("@/app/(app)/drive/viewer/media-view").then((m) => m.MediaView),
    { ssr: false, loading: Waiting }
);
const PdfView = dynamic(
    () => import("@/app/(app)/drive/viewer/pdf-view").then((m) => m.PdfView),
    { ssr: false, loading: Waiting }
);
const SheetEditor = dynamic(
    () => import("@/app/(app)/drive/viewer/sheet-editor").then((m) => m.SheetEditor),
    { ssr: false, loading: Waiting }
);
const DocView = dynamic(
    () => import("@/app/(app)/drive/viewer/doc-view").then((m) => m.DocView),
    { ssr: false, loading: Waiting }
);
const PptxView = dynamic(
    () => import("@/app/(app)/drive/viewer/pptx-view").then((m) => m.PptxView),
    { ssr: false, loading: Waiting }
);

const BUTTON =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11 [&_svg]:size-4";

export function rawUrl(sessionId: string, path: string, turn = 0): string {
    const query = new URLSearchParams({ sessionId, path });
    if (turn) query.set("v", String(turn));
    return `/api/agents/sessions/raw?${query.toString()}`;
}

export function DownloadFile({ sessionId, path }: { sessionId: string; path: string }) {
    const t = useTranslations("polar");
    return (
        <ui.Button asChild size="sm" variant="outline">
            <a href={`${rawUrl(sessionId, path)}&download=1`} download>
                <Download className="size-3.5" />
                {t("bench.viewer.download")}
            </a>
        </ui.Button>
    );
}

export function RawFileView({
    sessionId,
    path,
    view
}: {
    sessionId: string;
    path: string;
    view: ByteView;
}) {
    const t = useTranslations("polar");
    const [turn, setTurn] = useState(0);
    const src = rawUrl(sessionId, path, turn);
    const name = path.split("/").at(-1) ?? path;
    const target = { path, name };
    const pane = usePolarPane();
    const media = useRef<HTMLDivElement>(null);
    const [images, setImages] = useState<readonly string[]>([]);
    useEffect(() => {
        if (view !== "image") return;
        const controller = new AbortController();
        void polls
            .sessionFiles(sessionId, controller.signal)
            .then(({ answer }) => {
                if (answer?.kind === "files") setImages(siblingImages(answer.paths, path));
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [sessionId, path, view]);
    const at = images.indexOf(path);
    // The tab shows the neighbor instead: looking through a folder opens no tabs.
    const step = (way: 1 | -1) => {
        const next = images[(at + way + images.length) % images.length];
        if (next) pane?.become({ kind: "file", sessionId, path: next });
    };
    return (
        <div
            className="flex h-full min-h-0 min-w-0 flex-col"
            tabIndex={-1}
            onKeyDown={(event) => {
                if (view !== "image" || at < 0 || images.length < 2) return;
                if (event.key === "ArrowLeft") step(-1);
                else if (event.key === "ArrowRight") step(1);
            }}
        >
            <div className="flex min-h-7 shrink-0 items-center gap-1 border-b border-border px-3 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate font-mono" dir="ltr">
                    {path.split("/").join(" / ")}
                </span>
                <ui.CopyButton value={path} label={t("bench.editor.copyPath")} className="p-1" />
                {pane && at >= 0 && images.length > 1 ? (
                    <>
                        <span className="tabular-nums" dir="ltr">
                            {at + 1}/{images.length}
                        </span>
                        <button
                            type="button"
                            className={BUTTON}
                            aria-label={t("bench.viewer.previous")}
                            onClick={() => step(-1)}
                        >
                            <ChevronLeft className="rtl:rotate-180" />
                        </button>
                        <button
                            type="button"
                            className={BUTTON}
                            aria-label={t("bench.viewer.next")}
                            onClick={() => step(1)}
                        >
                            <ChevronRight className="rtl:rotate-180" />
                        </button>
                    </>
                ) : null}
                <button
                    type="button"
                    className={BUTTON}
                    aria-label={t("bench.viewer.reload")}
                    onClick={() => setTurn(turn + 1)}
                >
                    <RotateCw />
                </button>
                <a
                    className={BUTTON}
                    href={`${rawUrl(sessionId, path)}&download=1`}
                    download
                    aria-label={t("bench.viewer.download")}
                >
                    <Download />
                </a>
            </div>
            {view === "video" || view === "audio" || view === "pdf" ? (
                <PlaceNote
                    key={path}
                    paged={view === "pdf"}
                    time={() => media.current?.querySelector("video, audio")}
                    send={(at, text) => {
                        const lines = { path, from: 1, to: 1, at, text };
                        if (!pickForSession(sessionId, { lines }))
                            pane?.open({ kind: "session", sessionId }, { beside: true });
                    }}
                />
            ) : null}
            <div
                ref={media}
                className="relative min-h-0 flex-1 overflow-auto overscroll-contain"
            >
                <ClientMessages namespaces={["driveViewer"]} fallback={<Waiting />}>
                    {view === "image" ? (
                        <ImagePane key={src} src={src} name={name} />
                    ) : view === "video" || view === "audio" ? (
                        <MediaView key={src} src={src} kind={view} />
                    ) : view === "pdf" ? (
                        <PdfView src={src} target={target} readOnly />
                    ) : view === "sheet" ? (
                        <SheetEditor key={src} src={src} target={target} readOnly />
                    ) : view === "doc" ? (
                        <DocView key={src} src={src} readOnly />
                    ) : (
                        // Drawn in the tab: there is no stored file to render from.
                        <PptxView key={src} src={src} local />
                    )}
                </ClientMessages>
            </div>
        </div>
    );
}

/**
 * A note on a moment of a recording or a page of a document, put into the
 * session's message box. Nothing is sent: the person sends the message.
 */
function PlaceNote({
    paged,
    time,
    send
}: {
    paged: boolean;
    time: () => HTMLMediaElement | null | undefined;
    send: (at: string, text: string) => void;
}) {
    const t = useTranslations("polar");
    const [note, setNote] = useState("");
    const [page, setPage] = useState("1");
    const ready = note.trim().length > 0 && (!paged || Number(page) >= 1);
    return (
        <form
            className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-1"
            onSubmit={(event) => {
                event.preventDefault();
                if (!ready) return;
                const at = paged
                    ? t("bench.viewer.page", { page: Number(page) })
                    : clock(time()?.currentTime ?? 0);
                send(at, note.trim());
                setNote("");
            }}
        >
            {paged ? (
                <ui.Input
                    type="number"
                    min={1}
                    inputMode="numeric"
                    className="h-8 w-20"
                    aria-label={t("bench.viewer.pageNumber")}
                    value={page}
                    onChange={(event) => setPage(event.target.value)}
                />
            ) : null}
            <ui.Input
                className="h-8 min-w-0 flex-[1_1_10rem]"
                maxLength={2000}
                aria-label={t("bench.viewer.note")}
                placeholder={t("bench.viewer.note")}
                value={note}
                onChange={(event) => setNote(event.target.value)}
            />
            <ui.Button
                type="submit"
                size="sm"
                variant="outline"
                className={TOUCH_TARGET}
                disabled={!ready}
            >
                {paged ? t("bench.editor.addToChat") : t("bench.viewer.noteHere")}
            </ui.Button>
        </form>
    );
}

const CHECKERS =
    "[background-image:conic-gradient(hsl(var(--muted))_25%,transparent_0_50%,hsl(var(--muted))_0_75%,transparent_0)] [background-size:16px_16px]";

function ImagePane({ src, name }: { src: string; name: string }) {
    const t = useTranslations("polar");
    const look = useZoomPan();
    const [failed, setFailed] = useState(false);
    const [size, setSize] = useState("");
    const [copied, setCopied] = useState(false);
    const copy = async (image: HTMLImageElement) => {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        const png = new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("empty"))), "image/png")
        );
        // The item takes the promise, so the press still counts as the gesture.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        setCopied(true);
    };
    const [element, setElement] = useState<HTMLImageElement | null>(null);
    if (failed)
        return (
            <ui.EmptyState
                icon={<FileCode2 className="size-5" />}
                title={t("bench.viewer.failed")}
                description={name}
            />
        );
    return (
        <div
            ref={look.frameRef}
            {...look.frameProps}
            className={ui.cn(
                "relative size-full overflow-hidden",
                look.zoomed && "cursor-grab active:cursor-grabbing"
            )}
        >
            <div ref={look.targetRef} className="flex size-full items-center justify-center p-4">
                <img
                    ref={setElement}
                    src={src}
                    alt={name}
                    className={ui.cn("max-h-full max-w-full object-contain", CHECKERS)}
                    onError={() => setFailed(true)}
                    onLoad={(event) =>
                        setSize(
                            `${event.currentTarget.naturalWidth} x ${event.currentTarget.naturalHeight}`
                        )
                    }
                />
            </div>
            <div className="absolute bottom-2 end-2 flex items-center gap-1 rounded-md border border-border bg-background/90 px-1.5 text-xs text-muted-foreground">
                <span className="tabular-nums" dir="ltr">
                    {size}
                </span>
                {look.zoomed ? (
                    <button type="button" className="min-h-6 px-1" onClick={() => look.reset()}>
                        {t("bench.viewer.fit")}
                    </button>
                ) : null}
                <button
                    type="button"
                    className={BUTTON}
                    aria-label={t(copied ? "bench.viewer.copied" : "bench.viewer.copyImage")}
                    disabled={!element}
                    onClick={() => element && void copy(element).catch(() => undefined)}
                >
                    <Copy />
                </button>
            </div>
        </div>
    );
}

export function FilePreview({
    view,
    name,
    text,
    onQuote
}: {
    view: PreviewView;
    name: string;
    text: string;
    /** Words picked on the rendered page, for a note to the session. */
    onQuote?: (text: string) => void;
}) {
    return (
        <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
            {view === "markdown" ? (
                <ClientMessages namespaces={["driveViewer"]} fallback={<Waiting />}>
                    <div>
                        <Contents key={name} />
                        {markdownParts(text).map((part, index) =>
                            part.kind === "diagram" ? (
                                <Diagram key={index} code={part.source} />
                            ) : (
                                <Markdown key={index} text={part.source} />
                            )
                        )}
                        {onQuote ? <SelectionQuote onQuote={onQuote} /> : null}
                    </div>
                </ClientMessages>
            ) : view === "html" ? (
                // An opaque origin with no network: nothing of ours is in reach.
                <iframe
                    title={name}
                    sandbox={HTML_SANDBOX}
                    referrerPolicy="no-referrer"
                    srcDoc={htmlDocument(text)}
                    className="block size-full border-0 bg-white"
                />
            ) : view === "mermaid" ? (
                <div className="p-3">
                    <Diagram code={text} />
                </div>
            ) : view === "svg" ? (
                // Drawn by an image element, which runs no script in it.
                <div className="flex size-full items-center justify-center p-4">
                    <img
                        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`}
                        alt={name}
                        className={ui.cn("max-h-full max-w-full", CHECKERS)}
                    />
                </div>
            ) : view === "csv" ? (
                <ClientMessages namespaces={["driveViewer"]} fallback={<Waiting />}>
                    <Delimited name={name} text={text} />
                </ClientMessages>
            ) : (
                <ClientMessages namespaces={["driveViewer"]} fallback={<Waiting />}>
                    <NotebookView text={text} />
                </ClientMessages>
            )}
        </div>
    );
}

const DELIMITERS: readonly [Delimiter | null, string][] = [
    [null, "auto"],
    [",", ","],
    [";", ";"],
    ["\t", "tab"],
    ["|", "|"]
];

function Delimited({ name, text }: { name: string; text: string }) {
    const t = useTranslations("polar");
    const [cut, setCut] = useState<Delimiter | null>(null);
    const shown = useMemo(() => (cut ? asCommas(text, cut) : text), [text, cut]);
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div
                role="group"
                aria-label={t("bench.viewer.delimiter")}
                className="flex shrink-0 flex-wrap items-center gap-1 px-3 py-1 text-xs text-muted-foreground"
            >
                <span>{t("bench.viewer.delimiter")}</span>
                {DELIMITERS.map(([value, label]) => (
                    <ui.Button
                        key={label}
                        size="sm"
                        variant={cut === value ? "outline" : "ghost"}
                        aria-pressed={cut === value}
                        onClick={() => setCut(value)}
                    >
                        {label === "auto" || label === "tab" ? t(`bench.viewer.cut.${label}`) : label}
                    </ui.Button>
                ))}
            </div>
            <div className="relative min-h-0 flex-1">
                <Table key={cut ?? "auto"} name={name.replace(/\.tsv$/i, cut ? ".csv" : ".tsv")} text={shown} />
            </div>
        </div>
    );
}

/** The headings of the page above it, read when asked for. */
function Contents() {
    const t = useTranslations("polar");
    const [headings, setHeadings] = useState<readonly HTMLElement[]>([]);
    return (
        <details
            className="px-3 pt-2 text-xs"
            onToggle={(event) => {
                const page = event.currentTarget.parentElement;
                setHeadings(
                    event.currentTarget.open && page
                        ? [...page.querySelectorAll<HTMLElement>("h1, h2, h3")]
                        : []
                );
            }}
        >
            <summary className="cursor-pointer py-1 text-muted-foreground [@media(pointer:coarse)]:py-3">
                {t("bench.viewer.contents")}
            </summary>
            <ul className="max-h-60 overflow-y-auto overscroll-contain">
                {headings.map((heading, index) => (
                    <li key={index}>
                        <button
                            type="button"
                            className="block min-h-6 w-full truncate rounded px-1 text-start hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                            style={{ paddingInlineStart: `${Number(heading.tagName[1]) * 0.75}rem` }}
                            onClick={() => heading.scrollIntoView({ block: "start" })}
                        >
                            {heading.textContent}
                        </button>
                    </li>
                ))}
            </ul>
        </details>
    );
}

function Table({ name, text }: { name: string; text: string }) {
    const src = useMemo(() => URL.createObjectURL(new Blob([text], { type: "text/csv" })), [text]);
    useEffect(() => () => URL.revokeObjectURL(src), [src]);
    return <SheetEditor key={src} src={src} target={{ path: name, name }} readOnly />;
}

function Markdown({ text, bare = false }: { text: string; bare?: boolean }) {
    const [html, setHtml] = useState<string | null>(null);
    useEffect(() => {
        let alive = true;
        void renderMarkdown(text)
            .then((next) => {
                if (alive) setHtml(next);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [text]);
    if (html === null) return <ui.Skeleton className="m-3 h-16" />;
    return <MarkdownContent html={html} className={ui.cn(MARKDOWN_PROSE, bare && "p-0")} />;
}

function NotebookView({ text }: { text: string }) {
    const t = useTranslations("polar");
    const book = useMemo(() => parseNotebook(text), [text]);
    if (!book)
        return (
            <p role="alert" className="p-4 text-sm text-muted-foreground">
                {t("bench.viewer.notNotebook")}
            </p>
        );
    return (
        <div className="space-y-3 p-3">
            {book.cells.map((cell, index) => (
                <NotebookCell key={index} cell={cell} language={book.language || "python"} />
            ))}
            {book.cut ? (
                <p className="text-xs text-muted-foreground">
                    {t("bench.viewer.cellsLeft", { count: book.cut })}
                </p>
            ) : null}
        </div>
    );
}

const PRE = "overflow-x-auto whitespace-pre rounded-md p-3 font-mono text-xs";

function NotebookCell({ cell, language }: { cell: Cell; language: string }) {
    if (cell.kind === "markdown") return <Markdown text={cell.source} bare />;
    return (
        <div className="flex min-w-0 gap-2">
            <span
                className="w-9 shrink-0 pt-3 text-end font-mono text-xs text-muted-foreground"
                dir="ltr"
            >
                {cell.kind === "code" ? `[${cell.count ?? " "}]` : ""}
            </span>
            <div className="min-w-0 flex-1 space-y-2">
                <CodeView
                    value={cell.source}
                    language={cell.kind === "code" ? language : "txt"}
                    copyable={false}
                    label={language}
                />
                {cell.outputs.map((output, index) => (
                    <CellOutput key={index} output={output} />
                ))}
            </div>
        </div>
    );
}

function CellOutput({ output }: { output: Output }) {
    const [html, setHtml] = useState("");
    const raw = output.kind === "html" ? output.html : "";
    useEffect(() => {
        if (!raw) return;
        let alive = true;
        void sanitizeDocHtml(raw).then((next) => {
            if (alive) setHtml(next);
        });
        return () => {
            alive = false;
        };
    }, [raw]);
    if (output.kind === "image")
        return <img src={output.src} alt="" className="h-auto max-w-full" />;
    if (output.kind === "html")
        return (
            <div
                className="overflow-x-auto text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_th]:border [&_th]:border-border [&_th]:px-2"
                dangerouslySetInnerHTML={{ __html: html }}
            />
        );
    return (
        <pre
            className={ui.cn(PRE, "border border-border", output.error && "text-danger-ink")}
            dir="ltr"
        >
            {output.text}
        </pre>
    );
}
