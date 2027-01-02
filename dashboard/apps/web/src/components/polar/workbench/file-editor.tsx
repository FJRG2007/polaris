"use client";

/**
 * A file of a session's checkout, open to be read and written while the agent
 * works on the same files. What is typed is kept until it is saved; what the
 * agent writes shows up here by itself, and when both changed the file the
 * reader chooses.
 */

import { readStored, writeStored } from "@/lib/polar/stored";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { withContext } from "@/lib/polar/code-context-copy";
import { useDisplayFormat } from "@/components/display-format";
import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { flushSync } from "react-dom";
import { runAction } from "@/lib/run-action";
import { holdReload } from "@/lib/reload-safety";
import { useStoredSwitch } from "@/components/polar/stored-switch";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import type { FileAnswer } from "@/lib/agents/session-files";
import type { CodeSelection } from "@/components/code-editor";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PaneActions, pickForSession, usePolarPane } from "./pane";
import * as lookup from "./symbol-lookup";
import { DownloadFile, FilePreview } from "./file-view";
import type { BlamedLine } from "@/lib/polar/workbench/blame";
import { previewView, sourceLines } from "@/lib/polar/workbench/file-kind";
import * as polls from "@/components/agents/sessions/sessions-polls";
import * as checkout from "@/components/agents/sessions/checkout-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ArrowDown,
    ArrowUp,
    Eye,
    FileCode2,
    GitCompare,
    MessageSquarePlus,
    Save,
    TimerReset,
    Keyboard,
    Map as MapIcon,
    Paintbrush,
    WrapText,
    UserRoundSearch,
    Crosshair,
    Hash,
    ListTree,
    PenLine,
    Copy
} from "lucide-react";

const RichMarkdown = dynamic(() => import("./file-rich"), { ssr: false, loading: () => <Lines /> });

const Lines = () => (
    <div className="space-y-2 p-3" aria-busy>
        {[60, 85, 45, 70, 55, 80].map((width) => (
            <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
        ))}
    </div>
);
const CodeEditor = dynamic(() => import("@/components/code-editor"), {
    ssr: false,
    loading: Lines
});

/** Under the live watch, for a change that came with no word of it. */
const READ_MS = 10_000;
/** How long typing rests before an automatic save. */
const AUTO_SAVE_MS = 1_000;
const BUTTON =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 aria-pressed:bg-foreground/10 aria-pressed:text-foreground [@media(pointer:coarse)]:size-11 [&_svg]:size-4";

/** Saves what was typed in a file. True once it is on the session's machine. */
export async function saveDraft(
    sessionId: string,
    path: string,
    {
        force = false,
        format = false,
        onWritten
    }: {
        force?: boolean;
        format?: boolean;
        /** Told what is on the disk now, while the draft still stands. */
        onWritten?: (text: string, version: string) => void;
    } = {}
): Promise<{ version: string; formatted: boolean } | { problem: checkout.StepProblem }> {
    const key = drafts.fileKey(sessionId, path);
    const draft = drafts.draftOf(key);
    if (!draft) return { version: "", formatted: false };
    // Waits out an update of Polaris rather than failing in the middle of one.
    const answer = await runAction(
        () => checkout.writeFile(sessionId, { path, ...draft, force, format }),
        () => undefined
    );
    if (!answer) return { problem: "offline" };
    if (!answer.ok) return { problem: answer.problem };
    onWritten?.(draft.text, answer.version);
    // What was typed meanwhile is still unsaved, over what is there now.
    const now = drafts.draftOf(key);
    drafts.setDraft(
        key,
        now && now.text !== draft.text ? { ...now, version: answer.version } : null
    );
    return { version: answer.version, formatted: answer.formatted };
}

const WRAP_KEY = "polar-editor-wrap";

export function FileEditor({
    sessionId,
    path,
    live,
    stamp
}: {
    sessionId: string;
    path: string;
    live: boolean;
    /** Changes when the agent wrote something. */
    stamp: string;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const pane = usePolarPane();
    const visible = pane?.visible ?? true;
    const toast = ui.useToast();
    const key = drafts.fileKey(sessionId, path);
    const draft = drafts.useDraft(key);
    const comparing = drafts.useShowsChanges(key);
    const goTo = drafts.useLineAsked(key);
    const [file, setFile] = useState<FileAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [committed, setCommitted] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<checkout.StepProblem | null>(null);
    const [selection, setSelection] = useState<CodeSelection | null>(null);
    const [wrap, setWrapped] = useState(false);
    useEffect(() => setWrapped(readStored(WRAP_KEY) === "on"), []);
    const setWrap = (next: boolean) => {
        writeStored(WRAP_KEY, next ? "on" : "off");
        setWrapped(next);
    };
    // A notebook's source is JSON nobody reads: it opens as its cells.
    const [previewing, setPreviewing] = useState(previewView(path) === "notebook");
    /** Written as a page rather than as Markdown source. */
    const [rich, setRich] = useState(false);
    const preview = previewView(path);
    const jumps = lookup.useSymbolJumps(sessionId, path);
    const [asked, setAsked] = useState<lookup.LookUp | null>(null);
    const [finding, setFinding] = useState(false);
    const [lookUp, setLookUp] = useState<{ want: lookup.LookUp["want"]; turn: number } | null>(null);
    const ask = (want: lookup.LookUp["want"]) => setLookUp((now) => ({ want, turn: (now?.turn ?? 0) + 1 }));
    const cursor = useRef(1);
    const copyWithContext = () => {
        if (!selection) return;
        void writeClipboardText(withContext(path, selection)).then(
            () => toast.show({ title: t("bench.copied") }),
            () => toast.show({ title: t("bench.editor.copyFailed") })
        );
    };
    const [blaming, setBlaming] = useState(false);
    const [blamed, setBlamed] = useState<BlamedLine[] | null>(null);
    /** The line whose note was pressed, told in full above the text. */
    const [told, setTold] = useState<number | null>(null);
    const [chunk, setChunk] = useState<{ step: 1 | -1; turn: number } | null>(null);
    const step = (to: 1 | -1) => setChunk((now) => ({ step: to, turn: (now?.turn ?? 0) + 1 }));
    const [formatting, setFormatting] = useStoredSwitch("polar.formatOnSave");
    const [vim, setVim] = useStoredSwitch("polar.vim");
    // Drawn until somebody turns it off.
    const [noMap, setNoMap] = useStoredSwitch("polar.no-minimap");
    const [autoSave, setAutoSave] = useStoredSwitch("polar.autoSave");
    /** The agent's version, beside what was typed, when both changed. */
    const [comparingDisk, setComparingDisk] = useState(false);
    const reading = useRef(0);

    const read = useCallback(
        async (signal?: AbortSignal) => {
            const turn = ++reading.current;
            try {
                const { answer } = await polls.sessionFile({ sessionId, path }, signal);
                // An older read, or one from before a save, is not the news.
                if (turn !== reading.current) return;
                setFailed(!answer);
                if (answer) setFile(answer);
            } catch {
                if (!signal?.aborted && turn === reading.current) setFailed(true);
            }
        },
        [sessionId, path]
    );
    useEffect(() => {
        if (!visible) return;
        const controller = new AbortController();
        void read(controller.signal);
        const timer = live
            ? window.setInterval(() => {
                  if (document.visibilityState === "visible") void read(controller.signal);
              }, READ_MS)
            : undefined;
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live, visible, stamp]);
    useEffect(() => {
        if (!comparing || !visible) return;
        const controller = new AbortController();
        checkout
            .committedFile(sessionId, path, controller.signal)
            .then((answer) => setCommitted("text" in answer ? answer.text : null))
            .catch(() => undefined);
        return () => controller.abort();
    }, [comparing, visible, sessionId, path, stamp]);

    const disk = file?.kind === "text" ? file : null;
    const dirty = draft !== null;
    useEffect(() => {
        setTold(null);
        setBlamed(null);
        // Unsaved lines have no author yet, and would shift everyone else's.
        if (!blaming || dirty || !visible) return;
        const controller = new AbortController();
        checkout
            .blameFile(sessionId, path, controller.signal)
            .then((answer) => {
                if (answer.ok) setBlamed(answer.lines);
                else setProblem(answer.problem);
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [blaming, dirty, visible, sessionId, path, disk?.version]);
    const notes = useMemo(
        () =>
            blamed?.map((line) =>
                line.commit ? `${line.commit.slice(0, 7)} ${line.author}` : t("bench.blame.now")
            ) ?? null,
        [blamed, t]
    );
    const who = told === null ? undefined : blamed?.[told - 1];
    const deleted = file?.kind === "missing";
    const theirs = disk?.version ?? (deleted ? "-" : null);
    const conflict = dirty && theirs !== null && theirs !== draft.version;
    useEffect(() => {
        // The agent wrote the very same thing.
        if (draft && disk?.text === draft.text) drafts.setDraft(key, null);
        if (!conflict) setComparingDisk(false);
    }, [draft, disk, key, conflict]);
    useEffect(() => {
        if (!dirty) return;
        const release = holdReload();
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => {
            release();
            window.removeEventListener("beforeunload", warn);
        };
    }, [dirty]);

    const raw = draft?.text ?? disk?.text ?? "";
    // Decided by the file, not by each keystroke.
    const crlf = useMemo(
        () => drafts.forEditor(disk?.text ?? raw).crlf,
        [disk?.text, disk ? "" : raw]
    );
    const shown = useMemo(() => (crlf ? raw.replaceAll("\r\n", "\n") : raw), [raw, crlf]);
    const original = comparingDisk ? (disk?.text ?? "") : comparing ? committed : null;
    const editable = live && (disk ? disk.version !== undefined : dirty);

    const type = (text: string) => {
        const next = drafts.fromEditor(text, crlf);
        setProblem(null);
        const version = draft?.version ?? disk?.version;
        if (disk && next === disk.text && !conflict) drafts.setDraft(key, null);
        else if (version) drafts.setDraft(key, { text: next, version });
    };
    const save = async (force = false, byHand = true) => {
        const saved = drafts.draftOf(key);
        if (!saved || saving) return;
        if (conflict && !force) return setProblem("changed");
        setSaving(true);
        setProblem(null);
        const answer = await saveDraft(sessionId, path, {
            force,
            // Not under somebody still typing.
            format: formatting && byHand,
            // Drawn before the draft goes: with neither, the editor would fall
            // back to the old text for an instant, and the cursor and what is
            // selected would go with it.
            onWritten: (text, version) => {
                // A read that started before the save would put the old text back.
                reading.current += 1;
                flushSync(() => setFile({ kind: "text", path, text, version }));
            }
        });
        setSaving(false);
        if ("problem" in answer) {
            setProblem(answer.problem);
            if (answer.problem === "changed") void read();
            return;
        }
        if (answer.formatted) void read();
    };

    // Saved a moment after the typing stops. A conflict or a refused save waits
    // for the reader instead of being retried over.
    useEffect(() => {
        if (!autoSave || !dirty || !editable || conflict || saving || problem) return;
        const timer = setTimeout(() => void save(false, false), AUTO_SAVE_MS);
        return () => clearTimeout(timer);
        // `save` is made each render; what it saves is the draft.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoSave, draft, editable, conflict, saving, problem]);

    const name = path.split("/").at(-1) ?? path;
    const phrases = useMemo(
        () => ({
            Find: t("bench.editor.find"),
            Replace: t("bench.editor.replace"),
            next: t("bench.editor.next"),
            previous: t("bench.editor.previous"),
            all: t("bench.editor.all"),
            "match case": t("bench.editor.matchCase"),
            regexp: t("bench.editor.regexp"),
            "by word": t("bench.editor.byWord"),
            replace: t("bench.editor.replace"),
            "replace all": t("bench.editor.replaceAll"),
            close: t("bench.close"),
            "Go to line": t("bench.editor.goToLine"),
            go: t("bench.editor.go"),
            "Accept current": t("bench.editor.acceptCurrent"),
            "Accept incoming": t("bench.editor.acceptIncoming"),
            "Accept both": t("bench.editor.acceptBoth")
        }),
        [t]
    );

    if (!disk && !dirty && !(deleted && comparing && committed !== null)) {
        const reason =
            failed || file?.kind === "unavailable"
                ? "fileFailed"
                : file && file.kind !== "text"
                  ? file.kind
                  : null;
        if (!reason) return <Lines />;
        return (
            <ui.EmptyState
                icon={<FileCode2 className="size-5" />}
                title={t(`code.pane.${reason}`)}
                description={path}
                action={
                    failed ? (
                        <ui.Button size="sm" variant="outline" onClick={() => void read()}>
                            {t("bench.editor.retry")}
                        </ui.Button>
                    ) : reason === "binary" || reason === "tooLarge" ? (
                        <DownloadFile sessionId={sessionId} path={path} />
                    ) : undefined
                }
            />
        );
    }
    return (
        <div
            className="relative flex h-full min-h-0 min-w-0 flex-col"
            onKeyDown={(event) => {
                if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyZ") {
                    event.preventDefault();
                    setWrap(!wrap);
                    return;
                }
                if (event.shiftKey && (event.ctrlKey || event.metaKey) && event.code === "KeyO") {
                    event.preventDefault();
                    setFinding(true);
                    return;
                }
                if (selection && event.altKey && (event.ctrlKey || event.metaKey) && event.code === "KeyC") {
                    event.preventDefault();
                    copyWithContext();
                    return;
                }
                if (!preview || !event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
                if (event.code !== "KeyV") return;
                event.preventDefault();
                setPreviewing(!previewing);
            }}
        >
            <PaneActions>
                <lookup.TrailButtons
                    jumps={jumps}
                    line={() => cursor.current}
                    className={BUTTON}
                />
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={finding}
                    aria-label={t("bench.symbols.go")}
                    title={`${t("bench.symbols.go")} (Ctrl+Shift+O)`}
                    onClick={() => setFinding(!finding)}
                >
                    <Hash />
                </button>
                {(
                    [
                        ["definition", Crosshair, "F12"],
                        ["references", ListTree, "Shift+F12"]
                    ] as const
                ).map(([want, Icon, keys]) => (
                    <button
                        key={want}
                        type="button"
                        className={BUTTON}
                        aria-label={t(`bench.symbols.${want}`)}
                        aria-keyshortcuts={keys}
                        title={`${t(`bench.symbols.${want}`)} (${keys})`}
                        onClick={() => ask(want)}
                    >
                        <Icon />
                    </button>
                ))}
                {preview === "markdown" && editable ? (
                    <button
                        type="button"
                        className={BUTTON}
                        aria-pressed={rich}
                        aria-label={t("bench.viewer.rich")}
                        title={t("bench.viewer.rich")}
                        onClick={() => {
                            if (rich) return setRich(false);
                            void import("./file-rich").then((loaded) => {
                                if (!loaded.keepsAsWritten(shown))
                                    return toast.show({ title: t("bench.viewer.richWouldChange") });
                                setPreviewing(false);
                                setRich(true);
                            });
                        }}
                    >
                        <PenLine />
                    </button>
                ) : null}
                {preview ? (
                    <button
                        type="button"
                        className={BUTTON}
                        aria-pressed={previewing}
                        aria-label={t("bench.viewer.preview")}
                        aria-keyshortcuts="Control+Shift+V Meta+Shift+V"
                        title={t("bench.viewer.preview")}
                        onClick={() => setPreviewing(!previewing)}
                    >
                        <Eye />
                    </button>
                ) : null}
                <button
                    type="button"
                    className={BUTTON}
                    disabled={!dirty || saving}
                    aria-label={t("bench.editor.save")}
                    title={t("bench.editor.save")}
                    onClick={() => void save()}
                >
                    <Save />
                </button>
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={autoSave}
                    aria-label={t("bench.editor.autoSave")}
                    title={t("bench.editor.autoSave")}
                    onClick={() => setAutoSave(!autoSave)}
                >
                    <TimerReset />
                </button>
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={formatting}
                    aria-label={t("bench.editor.format")}
                    title={t("bench.editor.formatHint")}
                    onClick={() => setFormatting(!formatting)}
                >
                    <Paintbrush />
                </button>
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={comparing}
                    aria-label={t("bench.editor.changes")}
                    title={t("bench.editor.changes")}
                    onClick={() => drafts.showChanges(key, !comparing)}
                >
                    <GitCompare />
                </button>
                {original !== null
                    ? (
                          [
                              ["bench.editor.previousChange", ArrowUp, -1, "Shift+F7"],
                              ["bench.editor.nextChange", ArrowDown, 1, "F7"]
                          ] as const
                      ).map(([label, Icon, to, keys]) => (
                          <button
                              key={label}
                              type="button"
                              className={BUTTON}
                              aria-label={t(label)}
                              aria-keyshortcuts={keys}
                              title={`${t(label)} (${keys})`}
                              onClick={() => step(to)}
                          >
                              <Icon />
                          </button>
                      ))
                    : null}
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={blaming}
                    aria-label={t("bench.blame.show")}
                    title={t("bench.blame.show")}
                    onClick={() => setBlaming(!blaming)}
                >
                    <UserRoundSearch />
                </button>
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={wrap}
                    aria-label={t("bench.editor.wrap")}
                    title={t("bench.editor.wrap")}
                    onClick={() => setWrap(!wrap)}
                >
                    <WrapText />
                </button>
                <button
                    type="button"
                    className={BUTTON}
                    aria-pressed={vim}
                    aria-label={t("bench.editor.vim")}
                    title={t("bench.editor.vim")}
                    onClick={() => setVim(!vim)}
                >
                    <Keyboard />
                </button>
                <button
                    type="button"
                    className={`${BUTTON} max-sm:hidden`}
                    aria-pressed={!noMap}
                    aria-label={t("bench.editor.map")}
                    title={t("bench.editor.map")}
                    onClick={() => setNoMap(!noMap)}
                >
                    <MapIcon />
                </button>
            </PaneActions>
            <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border px-3 text-xs text-muted-foreground">
                <span className="min-w-0 truncate font-mono" title={path} dir="ltr">
                    {path.split("/").join(" / ")}
                </span>
                <ui.CopyButton value={path} label={t("bench.editor.copyPath")} className="p-1" />
                <span className="ms-auto shrink-0" role="status">
                    {saving
                        ? t("bench.editor.saving")
                        : dirty
                          ? t("bench.editor.unsaved")
                          : disk && !editable
                            ? t("bench.editor.readOnly")
                            : null}
                </span>
            </div>
            {conflict ? (
                <div
                    role="alert"
                    className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-warning-soft px-3 py-1.5 text-xs text-foreground"
                >
                    <span className="min-w-0 flex-1">
                        {t(deleted ? "bench.editor.deleted" : "bench.editor.changed")}
                    </span>
                    {deleted ? null : (
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            aria-pressed={comparingDisk}
                            onClick={() => setComparingDisk(!comparingDisk)}
                        >
                            {t("bench.editor.compare")}
                        </ui.Button>
                    )}
                    <ui.Button size="sm" variant="ghost" onClick={() => drafts.setDraft(key, null)}>
                        {t("bench.editor.takeTheirs")}
                    </ui.Button>
                    <ui.Button size="sm" variant="outline" onClick={() => void save(true)}>
                        {t("bench.editor.keepMine")}
                    </ui.Button>
                </div>
            ) : problem ? (
                <p
                    role="alert"
                    className="shrink-0 border-b border-border bg-danger-soft px-3 py-1.5 text-xs"
                >
                    {t(`bench.problem.${problem}`)}
                </p>
            ) : null}
            {who ? (
                <p
                    role="status"
                    className="shrink-0 border-b border-border px-3 py-1 text-xs text-muted-foreground"
                >
                    {who.commit
                        ? `${who.commit} - ${who.author} - ${display.date(who.at * 1000)} - ${who.summary}`
                        : t("bench.blame.now")}
                </p>
            ) : null}
            {finding ? (
                <lookup.SymbolPicker
                    sessionId={sessionId}
                    onPick={(place) => jumps.jump(cursor.current, place)}
                    onClose={() => setFinding(false)}
                />
            ) : null}
            {asked ? (
                <lookup.SymbolResults
                    sessionId={sessionId}
                    asked={asked}
                    onPick={(place) => jumps.jump(asked.line, place)}
                    onClose={() => setAsked(null)}
                />
            ) : null}
            {preview && previewing ? (
                <FilePreview
                    view={preview}
                    name={name}
                    sessionId={sessionId}
                    path={path}
                    text={shown}
                    onChange={editable ? type : undefined}
                    onQuote={(words) => {
                        const lines = { path, ...sourceLines(shown, words), text: words };
                        if (!pickForSession(sessionId, { lines }))
                            pane?.open({ kind: "session", sessionId }, { beside: true });
                    }}
                />
            ) : rich && editable ? (
                <RichMarkdown key={key} text={shown} label={path} onChange={type} />
            ) : (
                <CodeEditor
                    key={`${key}:${crlf}`}
                    value={shown}
                    onChange={type}
                    onSave={() => void save()}
                    onSelect={setSelection}
                    original={
                        original === null ? null : crlf ? original.replaceAll("\r\n", "\n") : original
                    }
                    revertLabel={t("bench.editor.revert")}
                    fileName={name}
                    ariaLabel={path}
                    readOnly={!editable}
                    wrap={wrap}
                    vim={vim}
                    map={!noMap}
                    goTo={goTo}
                    chunk={chunk}
                    phrases={phrases}
                    blame={notes}
                    onBlame={setTold}
                    lookUp={lookUp}
                    onLookUp={(word, line, want) => setAsked({ word, line, want })}
                    onLine={(line) => (cursor.current = line)}
                />
            )}
            {selection ? (
                <div className="absolute bottom-3 end-4 z-10 flex gap-2 [&>*]:shadow-lg">
                    <ui.Button
                        size="sm"
                        variant="secondary"
                        aria-keyshortcuts="Control+Alt+C Meta+Alt+C"
                        title={`${t("bench.editor.copyContextHint")} (Ctrl+Alt+C)`}
                        onClick={copyWithContext}
                    >
                        <Copy className="size-3.5" />
                        {t("bench.editor.copyContext")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                            const lines = { path, ...selection };
                            // Its thread may be closed: opened, it is there to take the next one.
                            if (!pickForSession(sessionId, { lines }))
                                pane?.open({ kind: "session", sessionId }, { beside: true });
                        }}
                    >
                        <MessageSquarePlus className="size-3.5" />
                        {t("bench.editor.addToChat")}
                    </ui.Button>
                </div>
            ) : null}
        </div>
    );
}
