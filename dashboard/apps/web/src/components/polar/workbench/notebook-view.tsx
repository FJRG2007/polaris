"use client";

/**
 * A notebook of the checkout: its cells read, changed and run on the session's
 * machine, with what each one showed under it.
 */

import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { FileMarkdown } from "./file-markdown";
import { CodeView } from "@/components/json-view";
import { useNotebookRun } from "./use-notebook-run";
import { useEffect, useMemo, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import * as book from "@/lib/polar/workbench/notebook-run";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { sanitizeDocHtml } from "@/app/(app)/drive/viewer/doc-html";
import {
    outputsOf,
    parseNotebook,
    type Cell,
    type Output
} from "@/lib/polar/workbench/notebook";
import { Check, Code2, Loader2, PenLine, Play, RotateCcw, Square, Trash2, Type } from "lucide-react";

const CodeEditor = dynamic(() => import("@/components/code-editor"), {
    ssr: false,
    loading: () => <ui.Skeleton className="h-full" />
});

const PRE = "overflow-x-auto whitespace-pre rounded-md p-3 font-mono text-xs";
const BUTTON =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 [@media(pointer:coarse)]:size-11 [&_svg]:size-4";

/** The editor is as tall as what is in it, up to a point. */
const editorHeight = (source: string) =>
    `${Math.min(28, source.split("\n").length * 1.25 + 1.5)}rem`;

/** A name for a cell the format wants named. */
const cellId = () => Math.random().toString(36).slice(2, 10);

export function NotebookView({
    text,
    sessionId,
    path,
    onChange
}: {
    text: string;
    sessionId: string;
    path: string;
    onChange?: (text: string) => void;
}) {
    const t = useTranslations("polar");
    const parsed = useMemo(() => parseNotebook(text), [text]);
    const kernel = useNotebookRun({ sessionId, path, text, onChange });
    const [editing, setEditing] = useState<number | null>(null);
    const [confirm, dialog] = useConfirm();
    if (!parsed)
        return (
            <p role="alert" className="p-4 text-sm text-muted-foreground">
                {t("bench.viewer.notNotebook")}
            </p>
        );
    const { cells } = parsed;
    const language = parsed.language || "python";
    const runs = kernel.may && /^i?python/i.test(language);
    const wanted = (index: number) => {
        const cell = cells[index];
        return cell?.kind === "code" && !cell.cut && cell.source.trim()
            ? [{ id: String(index), source: cell.source }]
            : [];
    };
    const start = (list: { id: string; source: string }[]) => {
        if (runs && list.length > 0) void kernel.step({ do: "run", cells: list });
    };
    const add = (at: number, kind: "code" | "markdown") => {
        onChange?.(book.withCell(text, at, kind, cellId()));
        setEditing(at);
    };
    const restart = async () => {
        const yes = await confirm({
            title: t("bench.notebook.restartTitle"),
            description: t("bench.notebook.restartWhy"),
            confirmLabel: t("bench.notebook.restart")
        });
        if (yes) void kernel.step({ do: "restart" });
    };
    return (
        <div>
            {dialog}
            {runs ? (
                <div
                    role="toolbar"
                    aria-label={t("bench.notebook.tools")}
                    className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b border-border bg-background px-3 py-1"
                >
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={kernel.busy || kernel.starting}
                        onClick={() => start(cells.flatMap((_, index) => wanted(index)))}
                    >
                        <Play className="size-3.5" />
                        {t("bench.notebook.runAll")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={!kernel.busy}
                        onClick={() => void kernel.step({ do: "interrupt" })}
                    >
                        <Square className="size-3.5" />
                        {t("bench.notebook.stop")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={!kernel.run || kernel.starting}
                        onClick={() => void restart()}
                    >
                        <RotateCcw className="size-3.5" />
                        {t("bench.notebook.restart")}
                    </ui.Button>
                    <span role="status" className="text-xs text-muted-foreground">
                        {kernel.busy || kernel.starting ? t("bench.notebook.running") : ""}
                    </span>
                </div>
            ) : null}
            {kernel.problem || kernel.tooBig ? (
                <p role="alert" className="border-b border-border bg-danger-soft px-3 py-1.5 text-xs">
                    {kernel.problem === "noPython"
                        ? t("bench.notebook.noPython")
                        : kernel.problem
                          ? t(`bench.problem.${kernel.problem}`)
                          : t("bench.notebook.tooBig")}
                </p>
            ) : null}
            <div className="space-y-3 p-3">
                {cells.map((cell, index) => {
                    const result = kernel.run?.cells[String(index)];
                    return (
                        <NotebookCell
                            key={index}
                            cell={cell}
                            index={index}
                            language={language}
                            result={result?.source === cell.source ? result : undefined}
                            editing={editing === index}
                            onEdit={
                                onChange && !cell.cut
                                    ? (open) => setEditing(open ? index : null)
                                    : undefined
                            }
                            onSource={(source) => onChange?.(book.withSource(text, index, source))}
                            onRun={runs && !cell.cut ? () => start(wanted(index)) : undefined}
                            onRemove={() => {
                                setEditing(null);
                                onChange?.(book.withoutCell(text, index));
                            }}
                        />
                    );
                })}
                {parsed.cut ? (
                    <p className="text-xs text-muted-foreground">
                        {t("bench.viewer.cellsLeft", { count: parsed.cut })}
                    </p>
                ) : onChange ? (
                    <div className="flex flex-wrap gap-1 ps-11">
                        <ui.Button
                            size="sm"
                            variant="outline"
                            onClick={() => add(cells.length, "code")}
                        >
                            <Code2 className="size-3.5" />
                            {t("bench.notebook.addCode")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="outline"
                            onClick={() => add(cells.length, "markdown")}
                        >
                            <Type className="size-3.5" />
                            {t("bench.notebook.addText")}
                        </ui.Button>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function NotebookCell({
    cell,
    index,
    language,
    result,
    editing,
    onEdit,
    onSource,
    onRun,
    onRemove
}: {
    cell: Cell;
    index: number;
    language: string;
    /** What it showed when it ran here. */
    result?: book.CellRun;
    editing: boolean;
    onEdit?: (open: boolean) => void;
    onSource: (source: string) => void;
    onRun?: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("polar");
    const number = index + 1;
    const code = cell.kind === "code";
    const active = result?.state === "running" || result?.state === "waiting";
    const outputs = useMemo(
        () => (code && result ? outputsOf(result.outputs) : cell.outputs),
        [code, result, cell.outputs]
    );
    const count = result ? result.count : cell.count;
    const name = code ? `cell-${number}.py` : `cell-${number}.md`;
    return (
        <div
            role="group"
            aria-label={t("bench.notebook.cell", { number })}
            className="group/cell flex min-w-0 gap-2"
            onKeyDownCapture={(event) => {
                if (event.key !== "Enter" || !(event.shiftKey || event.ctrlKey || event.metaKey))
                    return;
                if (!editing) return;
                event.preventDefault();
                event.stopPropagation();
                if (code) onRun?.();
                else onEdit?.(false);
            }}
        >
            <div className="flex w-9 shrink-0 flex-col items-end gap-1 pt-1.5 [@media(pointer:coarse)]:w-11">
                {code && onRun ? (
                    <button
                        type="button"
                        className={BUTTON}
                        disabled={active}
                        aria-label={t("bench.notebook.runCell", { number })}
                        title={`${t("bench.notebook.runCell", { number })} (Shift+Enter)`}
                        onClick={onRun}
                    >
                        {active ? <Loader2 className="animate-spin" /> : <Play />}
                    </button>
                ) : null}
                {code ? (
                    <span
                        className={ui.cn(
                            "font-mono text-xs text-muted-foreground",
                            !onRun && "pt-1.5"
                        )}
                        dir="ltr"
                    >
                        [{active ? "*" : (count ?? " ")}]
                    </span>
                ) : null}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
                {editing && onEdit ? (
                    <div
                        className="overflow-hidden rounded-md border border-ring"
                        style={{ height: editorHeight(cell.source) }}
                    >
                        <CodeEditor
                            value={cell.source}
                            onChange={onSource}
                            onSave={() => onEdit(false)}
                            fileName={name}
                            ariaLabel={t("bench.notebook.cell", { number })}
                            wrap={!code}
                        />
                    </div>
                ) : cell.kind === "markdown" ? (
                    <FileMarkdown text={cell.source} bare />
                ) : (
                    <CodeView
                        value={cell.source}
                        language={code ? language : "txt"}
                        copyable={false}
                        label={language}
                    />
                )}
                {outputs.map((output, at) => (
                    <CellOutput key={at} output={output} />
                ))}
            </div>
            {onEdit ? (
                <div className="flex shrink-0 flex-col gap-1 pt-1.5 transition-opacity focus-within:opacity-100 group-hover/cell:opacity-100 md:opacity-0 [@media(pointer:coarse)]:opacity-100">
                    <button
                        type="button"
                        className={BUTTON}
                        aria-label={t(
                            editing ? "bench.notebook.doneCell" : "bench.notebook.editCell",
                            { number }
                        )}
                        title={t(editing ? "bench.notebook.done" : "bench.notebook.edit")}
                        onClick={() => onEdit(!editing)}
                    >
                        {editing ? <Check /> : <PenLine />}
                    </button>
                    <button
                        type="button"
                        className={BUTTON}
                        aria-label={t("bench.notebook.removeCell", { number })}
                        title={t("bench.notebook.remove")}
                        onClick={onRemove}
                    >
                        <Trash2 />
                    </button>
                </div>
            ) : null}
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
