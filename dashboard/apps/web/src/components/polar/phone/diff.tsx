"use client";

/**
 * One file's diff on a phone: a single column of lines, wrapped or not, steps to
 * the previous and next change and file, and a note on any line. Notes wait
 * until they are sent to the agent together.
 */

import * as ui from "@polaris/ui";
import { PhoneSheet } from "./sheet";
import { runAction } from "@/lib/run-action";
import { sendAction } from "@/lib/poll-fetch";
import { holdReload } from "@/lib/reload-safety";
import { useConfirm } from "@/components/confirm-dialog";
import type { FileDiff } from "@/lib/agents/session-changes";
import { Counts } from "@/components/polar/workbench/git-panel";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { parseUnifiedDiff, type DiffLine, type LineComment } from "@/lib/agents/session-review-loop";
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Send, Undo2, WrapText, X } from "lucide-react";

/** Lines drawn at once. */
const LINES = 1500;

const TONE: Record<DiffLine["kind"], string> = {
    add: "bg-[var(--code-diff-add,var(--success-soft))]",
    remove: "bg-[var(--code-diff-remove,var(--danger-soft))]",
    context: "",
    hunk: "bg-muted text-muted-foreground",
    meta: "text-muted-foreground"
};

const ICON =
    "grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-foreground/10 disabled:opacity-40 aria-pressed:bg-foreground/10 aria-pressed:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-5";

// Notes outlive the diff they were written on: another file can be read, or the
// list, and they are still there to send.
const waiting = new Map<string, readonly LineComment[]>();
const listeners = new Set<() => void>();
const NONE: readonly LineComment[] = [];

export function setNotes(sessionId: string, notes: readonly LineComment[]): void {
    if (notes.length) waiting.set(sessionId, notes);
    else waiting.delete(sessionId);
    listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
};

/** Where each run of added or removed lines starts. */
export function changeStarts(lines: readonly DiffLine[]): number[] {
    const changed = (line?: DiffLine) => line?.kind === "add" || line?.kind === "remove";
    return lines.flatMap((line, at) => (changed(line) && !changed(lines[at - 1]) ? [at] : []));
}

const anchorOf = (line: DiffLine): { side: "new" | "old"; line: number } | null =>
    line.kind === "remove" && line.oldLine !== null
        ? { side: "old", line: line.oldLine }
        : (line.kind === "add" || line.kind === "context") && line.newLine !== null
          ? { side: "new", line: line.newLine }
          : null;

export function PhoneDiff({
    sessionId,
    path,
    paths,
    count,
    stamp,
    live,
    onPath,
    onBack,
    onChanged
}: {
    sessionId: string;
    path: string;
    /** The files previous and next walk through. */
    paths: readonly string[];
    count?: { added: number | null; removed: number | null };
    /** Moves when the file may have changed. */
    stamp: string;
    live: boolean;
    onPath: (path: string) => void;
    onBack: () => void;
    /** The file was put back. */
    onChanged: () => void;
}) {
    const t = useTranslations("polar");
    const [read, setRead] = useState<{ path: string; diff: FileDiff | "unreachable" } | null>(null);
    const [again, setAgain] = useState(0);
    const [wrap, setWrap] = useState(true);
    const [shown, setShown] = useState(LINES);
    const [noting, setNoting] = useState<{ side: "new" | "old"; line: number; code: string } | null>(null);
    const [draft, setDraft] = useState("");
    const [sending, setSending] = useState(false);
    const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
    const [confirm, confirmDialog] = useConfirm();
    const scroller = useRef<HTMLDivElement>(null);
    const at = useRef(-1);
    const notes = useSyncExternalStore(
        subscribe,
        () => waiting.get(sessionId) ?? NONE,
        () => NONE
    );

    useEffect(() => {
        const controller = new AbortController();
        void polls
            .sessionDiff({ sessionId, path }, controller.signal)
            .then((result) =>
                setRead({ path, diff: result.answer?.kind === "diff" ? result.answer.diff : "unreachable" })
            )
            .catch(() => {
                if (!controller.signal.aborted) setRead({ path, diff: "unreachable" });
            });
        return () => controller.abort();
    }, [sessionId, path, stamp, again]);
    useEffect(() => {
        at.current = -1;
        setShown(LINES);
        scroller.current?.scrollTo?.(0, 0);
    }, [path]);
    // Unsent notes would be lost with an update's reload.
    useEffect(() => (notes.length ? holdReload() : undefined), [notes.length]);

    const diff = read?.path === path ? read.diff : null;
    const lines = useMemo(() => (diff && diff !== "unreachable" && diff.kind === "diff" ? parseUnifiedDiff(diff.text) : []), [diff]);
    const starts = useMemo(() => changeStarts(lines), [lines]);
    const index = paths.indexOf(path);
    const byLine = useMemo(
        () => new Map(notes.filter((note) => note.path === path).map((note) => [`${note.side}:${note.line}`, note])),
        [notes, path]
    );

    const step = (by: 1 | -1) => {
        if (!starts.length) return;
        at.current = Math.max(0, Math.min(starts.length - 1, at.current + by));
        const line = starts[at.current]!;
        const go = () => scroller.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView?.({ block: "center" });
        if (line < shown) return go();
        setShown(line + LINES);
        requestAnimationFrame(go);
    };

    const save = () => {
        if (!noting || !draft.trim()) return;
        const note: LineComment = {
            path,
            side: noting.side,
            line: noting.line,
            code: noting.code.slice(0, 2000),
            body: draft.trim()
        };
        setNotes(sessionId, [
            ...notes.filter((each) => each.path !== path || each.side !== note.side || each.line !== note.line),
            note
        ]);
        setNoting(null);
        setSaid(null);
    };
    const ask = (op: "send" | "revert", input: object) =>
        runAction(
            () =>
                sendAction<{ error?: string; answer?: { kind: string; result?: string } }>(
                    "/api/agents/sessions/review",
                    { op, input }
                ),
            (text) => setSaid({ error: true, text })
        );
    const send = async () => {
        if (sending) return;
        setSending(true);
        setSaid(null);
        const sent = notes;
        const result = await ask("send", { sessionId, comments: sent });
        setSending(false);
        if (!result) return;
        if (result.error) return setSaid({ error: true, text: result.error });
        setNotes(sessionId, (waiting.get(sessionId) ?? NONE).filter((note) => !sent.includes(note)));
        setSaid({ error: false, text: t("phone.diff.sent") });
    };
    const revert = async () => {
        const ok = await confirm({
            title: t("phone.diff.revertTitle"),
            description: t("phone.diff.revertBody", { path }),
            confirmLabel: t("phone.diff.revert"),
            danger: true
        });
        if (!ok) return;
        const result = await ask("revert", { sessionId, path });
        if (!result) return;
        const done = result.answer?.kind === "done" && (result.answer.result === "reverted" || result.answer.result === "gone");
        if (result.error || !done) return setSaid({ error: true, text: result.error ?? t("phone.diff.revertFailed") });
        setSaid({ error: false, text: t("phone.diff.reverted") });
        setAgain((turn) => turn + 1);
        onChanged();
    };

    const name = path.split("/").at(-1) ?? path;
    return (
        <div className="flex h-full min-h-0 min-w-0 flex-col">
            {confirmDialog}
            <div className="flex shrink-0 items-center gap-1">
                <button type="button" className={ICON} aria-label={t("phone.diff.list")} onClick={onBack}>
                    <ArrowLeft />
                </button>
                <span className="min-w-0 flex-1" title={path}>
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        {index >= 0 ? t("phone.diff.position", { at: index + 1, total: paths.length }) : null}
                        <Counts of={count} />
                    </span>
                </span>
                {live ? (
                    <button type="button" className={ICON} aria-label={t("phone.diff.revert")} title={t("phone.diff.revert")} onClick={() => void revert()}>
                        <Undo2 />
                    </button>
                ) : null}
                <button type="button" className={ICON} aria-pressed={wrap} aria-label={t("bench.editor.wrap")} title={t("bench.editor.wrap")} onClick={() => setWrap(!wrap)}>
                    <WrapText />
                </button>
            </div>
            <div
                ref={scroller}
                role="region"
                aria-label={path}
                className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-md border border-border font-mono text-xs leading-5"
            >
                {diff === null ? (
                    <div className="space-y-2 p-3" aria-busy>
                        {[60, 85, 45, 70, 55].map((width) => (
                            <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
                        ))}
                    </div>
                ) : diff === "unreachable" || diff.kind !== "diff" ? (
                    <div className="space-y-2 p-4 font-sans text-sm text-muted-foreground">
                        <p role="alert">{t(`phone.diff.none.${diff === "unreachable" ? "failed" : diff.kind}`)}</p>
                        <ui.Button variant="outline" className="h-11" onClick={() => setAgain((turn) => turn + 1)}>
                            {t("bench.editor.retry")}
                        </ui.Button>
                    </div>
                ) : (
                    <div className={wrap ? "" : "w-max min-w-full"}>
                        {lines.slice(0, shown).map((line, i) => {
                            const anchor = anchorOf(line);
                            const note = anchor ? byLine.get(`${anchor.side}:${anchor.line}`) : undefined;
                            if (line.kind === "meta") return null;
                            return (
                                <div key={i} data-line={i}>
                                    <div
                                        role={anchor ? "button" : undefined}
                                        tabIndex={anchor ? 0 : undefined}
                                        aria-label={anchor ? `${t("phone.diff.noteOn", { line: anchor.line })}: ${line.text}` : undefined}
                                        onClick={() => {
                                            if (!anchor || window.getSelection()?.toString()) return;
                                            setDraft(note?.body ?? "");
                                            setNoting({ ...anchor, code: line.text });
                                        }}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter" && anchor) event.currentTarget.click();
                                        }}
                                        className={ui.cn("flex items-start", TONE[line.kind])}
                                    >
                                        <span className="w-9 shrink-0 select-none pe-1 text-end text-muted-foreground">
                                            {anchor?.line ?? ""}
                                        </span>
                                        <span className={ui.cn("min-w-0 flex-1 pe-2", wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre")}>
                                            {line.text || " "}
                                        </span>
                                    </div>
                                    {note ? (
                                        <div className="flex items-start gap-1 border-y border-border bg-card ps-3 font-sans text-sm">
                                            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words py-2">{note.body}</p>
                                            <button
                                                type="button"
                                                className={ICON}
                                                aria-label={t("phone.diff.removeNote")}
                                                onClick={() => setNotes(sessionId, notes.filter((each) => each !== note))}
                                            >
                                                <X />
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                        {lines.length > shown ? (
                            <ui.Button variant="ghost" className="h-11 w-full font-sans" onClick={() => setShown(shown + LINES)}>
                                {t("bench.showMore", { count: lines.length - shown })}
                            </ui.Button>
                        ) : null}
                    </div>
                )}
            </div>
            {said ? (
                <p role={said.error ? "alert" : "status"} className={ui.cn("px-1 pt-1 text-xs", said.error ? "text-danger-ink" : "text-muted-foreground")}>
                    {said.text}
                </p>
            ) : null}
            {notes.length > 0 ? (
                <ui.Button className="mt-1 h-11 shrink-0" disabled={sending || !live} onClick={() => void send()}>
                    <Send className="size-4" />
                    {t("phone.diff.send", { count: notes.length })}
                </ui.Button>
            ) : null}
            <div className="flex shrink-0 items-center justify-between pt-1">
                <button type="button" className={ICON} disabled={index <= 0} aria-label={t("phone.diff.previousFile")} onClick={() => onPath(paths[index - 1]!)}>
                    <ChevronLeft />
                </button>
                <button type="button" className={ICON} disabled={!starts.length} aria-label={t("phone.diff.previousChange")} onClick={() => step(-1)}>
                    <ChevronUp />
                </button>
                <button type="button" className={ICON} disabled={!starts.length} aria-label={t("phone.diff.nextChange")} onClick={() => step(1)}>
                    <ChevronDown />
                </button>
                <button
                    type="button"
                    className={ICON}
                    disabled={index < 0 || index >= paths.length - 1}
                    aria-label={t("phone.diff.nextFile")}
                    onClick={() => onPath(paths[index + 1]!)}
                >
                    <ChevronRight />
                </button>
            </div>
            <PhoneSheet
                open={noting !== null}
                onClose={() => setNoting(null)}
                title={noting ? t("phone.diff.noteOn", { line: noting.line }) : ""}
            >
                <ui.Textarea
                    rows={3}
                    autoFocus
                    maxLength={4000}
                    value={draft}
                    aria-label={t("phone.diff.note")}
                    placeholder={t("phone.diff.note")}
                    onChange={(event) => setDraft(event.target.value)}
                />
                <ui.Button className="mt-2 h-11 w-full" disabled={!draft.trim()} onClick={save}>
                    {t("phone.diff.saveNote")}
                </ui.Button>
            </PhoneSheet>
        </div>
    );
}
