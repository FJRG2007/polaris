"use client";

/**
 * What a step did, drawn by its kind once it is opened: a command with its
 * exit code, its output and its errors apart; a read with the file and its
 * lines; an edit as a diff; a search with its pattern and first hits; a web
 * step with its query and sources; a subagent with its task, progress and
 * report; an MCP tool with its server, arguments and answer; a to-do list as
 * a checklist. Each part is worked out here, only for the step that is open,
 * and drawn as text: nothing a tool answered reaches the page as markup.
 */

import { memo, useMemo, useState, type ReactNode } from "react";
import { cn, CopyButton } from "@polaris/ui";
import { CheckCircle2, Circle, CircleDot } from "lucide-react";
import * as display from "@/lib/polar/action-display";
import { diffEdits, looksLikePatch, parsePatch, type Diff, type DiffLine } from "@/lib/polar/action-diff";
import { readableOutput } from "@/lib/polar/fenced-output";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodeLine, JsonView } from "@/components/json-view";
import { useActionNow } from "@/components/polar/actions/action-clock";

/** Lines a diff shows before "Show the whole diff". */
const DIFF_LINES_CLOSED = 40;
/** The most of an answer read for a connector's fence or JSON. */
const READABLE_CHARS = 200_000;

/** The command a step ran, whole: painted as shell by the shared highlighter
 *  (which escapes what it is given), wrapped rather than cut, and copyable. */
function CommandLine({ command }: { command: string }) {
    const t = useTranslations("polar");
    return (
        <div className="group flex min-w-0 items-start gap-2 rounded bg-muted/50 py-1.5 pe-1 ps-2 text-[11px] leading-relaxed">
            <span className="shrink-0 select-none font-mono text-foreground-subtle" aria-hidden>
                $
            </span>
            <div className="max-h-40 min-w-0 flex-1 overflow-y-auto overscroll-contain">
                <CodeLine value={command} language="bash" className="block whitespace-pre-wrap break-all" />
            </div>
            <CopyButton
                value={command}
                label={t("code.step.command")}
                className="-my-0.5 shrink-0 transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
            />
        </div>
    );
}

/**
 * Output as the log it is: its first lines, "Show more" up to a ceiling the
 * page can draw, and a copy of all of it for anything past that.
 */
export function OutputBlock({
    text,
    label,
    tone = "plain"
}: {
    text: string;
    label: string;
    tone?: "plain" | "danger";
}) {
    const t = useTranslations("polar");
    const [more, setMore] = useState(false);
    const closed = useMemo(
        () => display.outputExcerpt(text, display.OUTPUT_LINES_CLOSED, display.OUTPUT_CHARS_OPEN),
        [text]
    );
    const open = useMemo(
        () => (more ? display.outputExcerpt(text, display.OUTPUT_LINES_OPEN, display.OUTPUT_CHARS_OPEN) : null),
        [text, more]
    );
    if (!text) return null;
    const shown = open ?? closed;
    const canMore = closed.hidden > 0 || closed.clipped;
    const cut = open ? open.hidden : 0;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="group relative min-w-0">
                {/* Logs have no grammar: plain text, as `CodeView` says. */}
                <pre
                    aria-label={label}
                    className={cn(
                        "max-h-96 min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded px-2 py-1.5 font-mono text-[11px] leading-relaxed",
                        tone === "danger" ? "bg-danger-soft text-danger-ink" : "bg-muted/50 text-muted-foreground"
                    )}
                >
                    {shown.shown}
                </pre>
                <CopyButton
                    value={text}
                    label={t("actionDisplay.output.copy")}
                    className="absolute end-1 top-1 transition-opacity focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                />
            </div>
            {canMore ? (
                <button
                    type="button"
                    onClick={() => setMore(!more)}
                    aria-expanded={more}
                    className="self-start rounded px-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                    {more ? t("code.step.showLess") : t("code.step.showAll", { count: closed.total })}
                </button>
            ) : null}
            {cut > 0 || (open?.clipped ?? false) ? (
                <p className="px-1 text-[11px] text-foreground-subtle">{t("actionDisplay.output.cut", { count: Math.max(cut, 1) })}</p>
            ) : null}
        </div>
    );
}

function Gutter({ value }: { value: number | null }) {
    return (
        <span className="w-8 shrink-0 select-none pe-1 text-end tabular-nums text-foreground-subtle" aria-hidden>
            {value ?? ""}
        </span>
    );
}

const DiffRow = memo(function DiffRow({ line }: { line: DiffLine }) {
    const t = useTranslations("polar");
    if (line.kind === "file") {
        return <div className="truncate px-2 py-0.5 font-medium text-foreground">{line.text}</div>;
    }
    if (line.kind === "hunk") {
        return (
            <div className="truncate bg-muted px-2 py-0.5 text-foreground-subtle">
                {line.oldNo !== null && line.newNo !== null ? `@@ -${line.oldNo} +${line.newNo} @@ ${line.text}` : `@@ ${line.text}`}
            </div>
        );
    }
    const mark = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    return (
        <div
            className={cn(
                "flex min-w-0",
                line.kind === "add" && "bg-success-soft text-success-ink",
                line.kind === "del" && "bg-danger-soft text-danger-ink"
            )}
        >
            <Gutter value={line.oldNo} />
            <Gutter value={line.newNo} />
            <span className="w-3 shrink-0 select-none text-center" aria-hidden>
                {mark}
            </span>
            {line.kind !== "ctx" ? (
                <span className="sr-only">{line.kind === "add" ? t("actionDisplay.diff.addedLine") : t("actionDisplay.diff.removedLine")}</span>
            ) : null}
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pe-2">{line.text || " "}</span>
        </div>
    );
});

/** A diff, its first lines drawn and the rest on request, with what it
 *  added and removed counted above it. */
export function DiffView({ diff, file }: { diff: Diff; file: string | null }) {
    const t = useTranslations("polar");
    const [all, setAll] = useState(false);
    if (diff.lines.length === 0) {
        return <p className="px-2 text-[11px] text-foreground-subtle">{t("actionDisplay.diff.none")}</p>;
    }
    const shown = all ? diff.lines : diff.lines.slice(0, DIFF_LINES_CLOSED);
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 px-1 text-[11px] tabular-nums">
                <span className="text-success-ink">{t("actionDisplay.diff.added", { count: diff.added })}</span>
                <span className="text-danger-ink">{t("actionDisplay.diff.removed", { count: diff.removed })}</span>
            </p>
            <div
                role="group"
                aria-label={file ? t("actionDisplay.diff.label", { file }) : t("actionDisplay.diff.labelAny")}
                className="max-h-[32rem] min-w-0 overflow-auto overscroll-contain rounded border border-border font-mono text-[11px] leading-relaxed"
            >
                {shown.map((line, index) => (
                    <DiffRow key={index} line={line} />
                ))}
            </div>
            {diff.lines.length > DIFF_LINES_CLOSED ? (
                <button
                    type="button"
                    onClick={() => setAll(!all)}
                    aria-expanded={all}
                    className="self-start rounded px-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                    {all ? t("code.step.showLess") : t("actionDisplay.diff.showAll")}
                </button>
            ) : null}
            {diff.cut > 0 ? (
                <p className="px-1 text-[11px] text-foreground-subtle">{t("actionDisplay.output.cut", { count: diff.cut })}</p>
            ) : null}
        </div>
    );
}

/** The path a step acted on, whole, with the lines it read beside it. */
function PathLine({ path, lines }: { path: string; lines: { from: number; to: number | null } | null }) {
    const t = useTranslations("polar");
    return (
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 px-1 text-[11px]">
            <span className="min-w-0 break-all font-mono text-foreground">{path}</span>
            {lines ? (
                <span className="shrink-0 tabular-nums text-foreground-subtle">
                    {lines.to !== null ? t("actionDisplay.read.lines", { from: lines.from, to: lines.to }) : t("actionDisplay.read.from", { from: lines.from })}
                </span>
            ) : null}
        </p>
    );
}

function NoOutput() {
    const t = useTranslations("polar");
    return <p className="px-2 text-[11px] text-foreground-subtle">{t("code.step.noOutput")}</p>;
}

function ErrorText({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    return step.error ? <OutputBlock text={step.error} label={t("elements.error")} tone="danger" /> : null;
}

function CommandEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    const failed = step.state === "failed" || (step.exitCode !== null && step.exitCode !== 0);
    const quiet = !step.output && !step.stderr && !step.error;
    return (
        <>
            {step.command ? <CommandLine command={step.command} /> : null}
            {step.exitCode !== null ? (
                <p className={cn("px-1 text-[11px] tabular-nums", failed ? "text-danger-ink" : "text-foreground-subtle")}>
                    {t("actionDisplay.command.exit", { code: step.exitCode })}
                </p>
            ) : null}
            <OutputBlock text={step.output} label={t("code.step.output")} tone={step.state === "failed" ? "danger" : "plain"} />
            {step.stderr ? <OutputBlock text={step.stderr} label={t("actionDisplay.command.stderr")} tone="danger" /> : null}
            <ErrorText step={step} />
            {quiet && !display.isLive(step) ? <NoOutput /> : null}
        </>
    );
}

function ReadEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    const facts = useMemo(() => display.outputFacts(step), [step]);
    return (
        <>
            {step.path ? <PathLine path={step.path} lines={facts.lines ?? step.range} /> : null}
            {step.verb === "list" && facts.hits.length > 0 ? (
                <HitList hits={facts.hits} count={facts.hitCount} />
            ) : (
                <OutputBlock text={step.output} label={t("code.step.output")} />
            )}
            <ErrorText step={step} />
        </>
    );
}

function diffOf(step: display.ActionStep): Diff | null {
    if (step.edits.length > 0) return diffEdits(step.edits);
    if (step.patch) return parsePatch(step.patch);
    if (step.output && looksLikePatch(step.output)) return parsePatch(step.output);
    return null;
}

function EditEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    // Worked out only now that the step is open, and once per step.
    const diff = useMemo(() => diffOf(step), [step]);
    const file = step.path ? (step.path.split(/[\\/]/).at(-1) ?? step.path) : null;
    const answeredWithDiff = diff !== null && step.edits.length === 0 && !step.patch;
    return (
        <>
            {step.path ? <PathLine path={step.path} lines={null} /> : null}
            {diff ? <DiffView diff={diff} file={file} /> : null}
            {!answeredWithDiff && (diff === null || step.state === "failed") ? (
                <OutputBlock text={step.output} label={t("code.step.output")} />
            ) : null}
            <ErrorText step={step} />
            {diff === null && !step.output && !step.error && !display.isLive(step) ? <NoOutput /> : null}
        </>
    );
}

function HitList({ hits, count }: { hits: readonly string[]; count: number }) {
    const t = useTranslations("polar");
    return (
        <div className="flex min-w-0 flex-col gap-0.5">
            <ul className="flex min-w-0 flex-col rounded bg-muted/50 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
                {hits.map((hit, index) => (
                    <li key={index} className="min-w-0 truncate" title={hit}>
                        {hit}
                    </li>
                ))}
            </ul>
            {count > hits.length ? (
                <p className="px-1 text-[11px] text-foreground-subtle">{t("actionDisplay.search.more", { count: count - hits.length })}</p>
            ) : null}
        </div>
    );
}

function SearchEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    const facts = useMemo(() => display.outputFacts(step), [step]);
    return (
        <>
            {step.pattern ? (
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 px-1 text-[11px]">
                    <span className="min-w-0 break-all rounded bg-muted/50 px-1">
                        <CodeLine value={step.pattern} language="plaintext" />
                    </span>
                    {step.path ? <span className="min-w-0 break-all text-foreground-subtle">{t("actionDisplay.search.in", { path: step.path })}</span> : null}
                </p>
            ) : null}
            {step.state === "done" ? (
                <p className="px-1 text-[11px] tabular-nums text-foreground-subtle">{t("actionDisplay.search.hits", { count: facts.hitCount })}</p>
            ) : null}
            {facts.hits.length > 0 ? <HitList hits={facts.hits} count={facts.hitCount} /> : null}
            <ErrorText step={step} />
        </>
    );
}

/** An address as a link that leaves Polaris, named by its site and path. */
function SourceLink({ href }: { href: string }) {
    let label = href;
    try {
        const url = new URL(href);
        label = `${url.hostname.replace(/^www\./, "")}${url.pathname === "/" ? "" : url.pathname}`;
    } catch {
        // Not an address after all: kept as text, and the regex only finds http(s).
    }
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="min-w-0 truncate text-primary hover:underline"
            title={href}
        >
            {label}
        </a>
    );
}

function WebEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    const facts = useMemo(() => display.outputFacts(step), [step]);
    const asked = step.query ?? step.url;
    return (
        <>
            {asked ? (
                <p className="flex min-w-0 items-center gap-2 px-1 text-[11px]">
                    <span className="shrink-0 text-foreground-subtle">{step.query ? t("actionDisplay.web.query") : t("actionDisplay.web.page")}</span>
                    <span className="min-w-0 break-all text-foreground">{asked}</span>
                </p>
            ) : null}
            {facts.sources.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-0.5 px-1 text-[11px]">
                    <p className="text-foreground-subtle">{t("actionDisplay.web.sources")}</p>
                    <ul className="flex min-w-0 flex-col">
                        {facts.sources.map((source) => (
                            <li key={source} className="flex min-w-0">
                                <SourceLink href={source} />
                            </li>
                        ))}
                    </ul>
                </div>
            ) : (
                <OutputBlock text={step.output} label={t("code.step.output")} />
            )}
            <ErrorText step={step} />
        </>
    );
}

/** A subagent's live line and status, from where its caller reads them. */
export interface TaskProgress {
    readonly status: string;
    /** What it is doing now, in words; null before its first step. */
    readonly line: string | null;
    readonly startedAt: number | null;
    readonly endedAt: number | null;
}

function TaskTime({ progress }: { progress: TaskProgress }) {
    const t = useTranslations("polar");
    const live = progress.endedAt === null;
    // The page's one ticker, only while it runs.
    const now = useActionNow(live && progress.startedAt !== null);
    if (progress.startedAt === null) return null;
    return (
        <span className="shrink-0 tabular-nums">
            {display.formatElapsed(t, (progress.endedAt ?? now) - progress.startedAt)}
        </span>
    );
}

function TaskEffect({ step, progress }: { step: display.ActionStep; progress: TaskProgress | null }) {
    const t = useTranslations("polar");
    return (
        <>
            {step.description ? <p className="px-1 text-[11px] text-foreground">{step.description}</p> : null}
            {progress ? (
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 px-1 text-[11px] text-foreground-subtle">
                    <span className="shrink-0">{progress.status}</span>
                    <TaskTime progress={progress} />
                    {progress.line && progress.endedAt === null ? (
                        <span className="min-w-0 truncate" title={progress.line}>
                            {t("actionDisplay.task.now", { step: progress.line })}
                        </span>
                    ) : null}
                </p>
            ) : null}
            {step.output ? <OutputBlock text={step.output} label={t("actionDisplay.task.report")} /> : null}
            <ErrorText step={step} />
        </>
    );
}

function TodoEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    if (step.todos.length === 0) return <OtherEffect step={step} />;
    return (
        <ul aria-label={t("actionDisplay.todo.label")} className="flex min-w-0 flex-col gap-1 px-1 text-xs">
            {step.todos.map((item, index) => (
                <li key={index} className="flex min-w-0 items-start gap-2">
                    {item.status === "completed" ? (
                        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success-ink" aria-hidden />
                    ) : item.status === "in_progress" ? (
                        <CircleDot className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                    ) : (
                        <Circle className="mt-0.5 size-3.5 shrink-0 text-foreground-subtle" aria-hidden />
                    )}
                    <span className="sr-only">{t(`actionDisplay.todo.${item.status}`)}</span>
                    <span
                        className={cn(
                            "min-w-0 break-words",
                            item.status === "completed" && "text-muted-foreground line-through",
                            item.status === "in_progress" && "font-medium text-foreground"
                        )}
                    >
                        {item.text}
                    </span>
                </li>
            ))}
        </ul>
    );
}

/** An answer read for what it is: a connector's fenced reply is named as
 *  coming from it, and JSON is painted as JSON. */
function Answer({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    const read = useMemo(() => (step.output ? readableOutput(step.output.slice(0, READABLE_CHARS)) : null), [step.output]);
    if (!read) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            {read.connector !== null ? (
                <p className="min-w-0 truncate px-1 text-[11px] text-foreground-subtle" title={read.connector}>
                    {read.connector ? t("elements.untrustedFrom", { connector: read.connector }) : t("elements.untrusted")}
                </p>
            ) : null}
            {read.json ? (
                <JsonView value={read.body} className="max-h-56" label={t("elements.result")} />
            ) : (
                <OutputBlock text={read.body} label={t("elements.result")} />
            )}
        </div>
    );
}

function Args({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    if (step.args.length === 0) return null;
    return (
        <dl aria-label={t("actionDisplay.mcp.args")} className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-1 text-[11px]">
            {step.args.map(([name, value]) => (
                <div key={name} className="contents">
                    <dt className="min-w-0 truncate font-mono text-foreground-subtle">{name}</dt>
                    <dd className="min-w-0 break-all text-foreground">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

function McpEffect({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    return (
        <>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1 px-1 text-[11px] text-foreground-subtle">
                <span>{t("actionDisplay.mcp.server")}</span>
                <span className="font-mono text-foreground">{step.server}</span>
                <span aria-hidden>/</span>
                <span className="font-mono text-foreground">{step.tool}</span>
            </p>
            <Args step={step} />
            <Answer step={step} />
            <ErrorText step={step} />
        </>
    );
}

function OtherEffect({ step }: { step: display.ActionStep }) {
    const object = step.raw && typeof step.raw === "object";
    return (
        <>
            {object && step.args.length > 0 ? (
                <Args step={step} />
            ) : step.input.trim() && !object ? (
                <p className="min-w-0 break-all rounded bg-muted/50 px-2 py-1.5 text-[11px]">{step.input}</p>
            ) : null}
            <Answer step={step} />
            <ErrorText step={step} />
            {!step.output && !step.error && step.state === "done" ? <NoOutput /> : null}
        </>
    );
}

/** What one step did, by its kind. */
export function ActionEffect({ step, progress = null }: { step: display.ActionStep; progress?: TaskProgress | null }): ReactNode {
    switch (step.family) {
        case "command":
            return <CommandEffect step={step} />;
        case "edit":
            return <EditEffect step={step} />;
        case "explore":
            return step.verb === "grep" || step.verb === "glob" ? <SearchEffect step={step} /> : <ReadEffect step={step} />;
        case "web":
            return <WebEffect step={step} />;
        case "task":
            return <TaskEffect step={step} progress={progress} />;
        case "todo":
            return <TodoEffect step={step} />;
        case "mcp":
            return <McpEffect step={step} />;
        default:
            return <OtherEffect step={step} />;
    }
}
