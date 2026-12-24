"use client";

/**
 * The agent's work, the way the Claude Code app shows it: between the
 * answer's paragraphs, one gray line per group of steps - "Ran 4 commands",
 * "Read 3 files, searched for 2 patterns", "Edited polar.json" - with a
 * chevron that opens it. While a group runs its line is in the present with
 * dots that move and the time it has been at it ("Running 2 subagents 3m
 * 9s"); once it ends the line says what it did and how long it took. Opened,
 * a group of one shows what that step did; a group of several lists its
 * steps, each opening the same way. Polar Code's thread and Polar's chat
 * both draw with these.
 *
 * Built to stay smooth on a thread of thousands of steps: rows draw again
 * only when what they show changed (`groupSignature`), a long list draws its
 * latest groups and offers the earlier ones, an opened group lists its steps
 * a page at a time, every live time reads one shared ticker, and what an
 * opened step shows is worked out only once it is opened.
 */

import { Fragment, memo, useId, useReducer, type ReactNode } from "react";
import { cn } from "@polaris/ui";
import {
    Bot,
    CheckCircle2,
    ChevronRight,
    CircleSlash,
    Clock,
    FilePen,
    FileText,
    Globe,
    ListChecks,
    Plug,
    SquareTerminal,
    Wrench,
    XCircle
} from "lucide-react";
import * as display from "@/lib/polar/action-display";
import * as steps from "@/lib/polar/code-steps";
import { stepLine, stepTime, stepWords, type StepWords } from "@/lib/polar/step-words";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { CodeLine } from "@/components/json-view";
import { ActionEffect, type TaskProgress } from "@/components/polar/actions/action-effects";
import { useActionNow } from "@/components/polar/actions/action-clock";

type Translate = NamespaceTranslator<"polar">;

/** Steps an opened group draws before "Show more steps". */
export const STEPS_PAGE = 50;
/** Groups a timeline draws before offering the earlier ones. */
export const GROUPS_PAGE = 80;

const ICON = "size-3.5 shrink-0";

const FAMILY_ICONS: Record<display.ActionFamily, ReactNode> = {
    command: <SquareTerminal className={ICON} aria-hidden />,
    explore: <FileText className={ICON} aria-hidden />,
    edit: <FilePen className={ICON} aria-hidden />,
    web: <Globe className={ICON} aria-hidden />,
    task: <Bot className={ICON} aria-hidden />,
    todo: <ListChecks className={ICON} aria-hidden />,
    mcp: <Plug className={ICON} aria-hidden />,
    other: <Wrench className={ICON} aria-hidden />
};

// ---------------------------------------------------------------------------
// Remembering what was opened

const OPEN_KEY = "polar.action.";
/** What this tab opened or closed, read from session storage once per key. */
const opened = new Map<string, boolean | null>();

function storedOpen(key: string): boolean | null {
    if (opened.has(key)) return opened.get(key)!;
    let found: boolean | null = null;
    try {
        const value = window.sessionStorage.getItem(OPEN_KEY + key);
        found = value === "1" ? true : value === "0" ? false : null;
    } catch {
        // A private window: it simply forgets on reload.
    }
    opened.set(key, found);
    return found;
}

function storeOpen(key: string, open: boolean): void {
    opened.set(key, open);
    try {
        window.sessionStorage.setItem(OPEN_KEY + key, open ? "1" : "0");
    } catch {
        // Kept for this page only.
    }
}

/**
 * Whether a row is open: what the person chose for it in this tab, else the
 * default. The choice is kept per default, so "Expand steps" opens
 * everything and "Collapse steps" brings back what was chosen before.
 */
export function useRememberedOpen(id: string, fallback: boolean): [boolean, () => void] {
    const [, redraw] = useReducer((value: number) => value + 1, 0);
    const key = `${id}:${fallback ? 1 : 0}`;
    const open = storedOpen(key) ?? fallback;
    return [
        open,
        () => {
            storeOpen(key, !open);
            redraw();
        }
    ];
}

/** Forgets every choice: for tests, which share one module between cases. */
export function forgetOpened(): void {
    opened.clear();
}

// ---------------------------------------------------------------------------
// Pieces

/** Three dots that pulse while a group runs, still under reduced motion. */
export function RunningDots() {
    return (
        <span
            className="inline-flex w-3.5 shrink-0 items-center justify-center gap-[2px]"
            aria-hidden
            data-running-dots
        >
            {[0, 1, 2].map((index) => (
                <span
                    key={index}
                    className="size-[3px] rounded-full bg-current motion-safe:animate-pulse"
                    style={{ animationDelay: `${index * 180}ms` }}
                />
            ))}
        </span>
    );
}

function StateIcon({
    state,
    family
}: {
    state: display.ActionState;
    family: display.ActionFamily;
}) {
    switch (state) {
        case "running":
            return <RunningDots />;
        case "waiting":
            return <Clock className={cn(ICON, "text-warning-ink")} aria-hidden />;
        case "failed":
            return <XCircle className={cn(ICON, "text-danger-ink")} aria-hidden />;
        case "denied":
        case "ended":
            return <CircleSlash className={cn(ICON, "text-foreground-subtle")} aria-hidden />;
        default:
            return <span className="text-foreground-subtle">{FAMILY_ICONS[family]}</span>;
    }
}

/** The list joiner in the reader's language: "a, b and c", "a, b y c". */
function useJoin(): (parts: readonly string[]) => string {
    const locale = useLocale();
    return (parts) => {
        try {
            return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
                parts
            );
        } catch {
            return parts.join(", ");
        }
    };
}

/** A step's words for its own row: the caller's or the model's when given,
 *  else the table's verb, target and result. */
function rowWords(t: Translate, step: display.ActionStep): StepWords {
    if (step.title) return { label: step.title, target: null, result: null };
    // A described command keeps the command beside its description, so a
    // fold of them reads as what each did and what it ran.
    if (step.description && step.family === "command") {
        return {
            label: step.description,
            target: stepWords(t, display.codeStepOf(step)).target,
            result: null
        };
    }
    if (step.description && step.family === "task") {
        return { label: step.description, target: null, result: null };
    }
    if (step.family === "mcp" || step.family === "todo") {
        return {
            label: display.stepSaid(t, step, (one) => stepLine(t, one)),
            target: null,
            result: null
        };
    }
    return stepWords(t, display.codeStepOf(step));
}

/** The thing a row acted on, beside its words: a command or a pattern
 *  painted as code, a file as a chip, a query or a site as text. */
function TargetMark({ target }: { target: steps.StepTarget }) {
    if ("code" in target) {
        return (
            <span className="min-w-0 flex-1 truncate text-[11px]">
                <CodeLine value={target.code} language="bash" />
            </span>
        );
    }
    if ("file" in target) {
        return (
            <span className="flex min-w-0 flex-1">
                <span className="min-w-0 truncate rounded bg-muted px-1.5 font-mono text-[11px] text-foreground">
                    {target.file}
                </span>
            </span>
        );
    }
    return <span className="min-w-0 flex-1 truncate text-foreground-subtle">{target.text}</span>;
}

function StateMark({ state }: { state: display.ActionState }) {
    const t = useTranslations("polar");
    const label = t(`actionDisplay.state.${state}`);
    const icon =
        state === "running" ? (
            <RunningDots />
        ) : state === "waiting" ? (
            <Clock className={cn(ICON, "text-warning-ink")} aria-hidden />
        ) : state === "done" ? (
            <CheckCircle2 className={cn(ICON, "text-success-ink")} aria-hidden />
        ) : state === "failed" ? (
            <XCircle className={cn(ICON, "text-danger-ink")} aria-hidden />
        ) : (
            <CircleSlash className={cn(ICON, "text-foreground-subtle")} aria-hidden />
        );
    return (
        <span className="inline-flex shrink-0 items-center" title={label}>
            {icon}
            <span className="sr-only">{label}</span>
        </span>
    );
}

/** A finished command's exit code and how long it took, on its row. */
function CommandFacts({ step }: { step: display.ActionStep }) {
    const t = useTranslations("polar");
    if (display.isLive(step)) return null;
    const took = stepTime(t, step.ms);
    if (step.exitCode === null && took === null) return null;
    return (
        <span
            className="inline-flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-foreground-subtle"
            data-command-facts
        >
            {step.exitCode !== null ? (
                <span className={cn(step.exitCode !== 0 && "text-danger-ink")}>
                    {t("actionDisplay.command.exitShort", { code: step.exitCode })}
                </span>
            ) : null}
            {took !== null ? <span className="max-sm:hidden">{took}</span> : null}
        </span>
    );
}

// ---------------------------------------------------------------------------
// One step

/**
 * One step: its line, and under it what it did. `defaultOpen` is the view's
 * default (Polar Code's "detailed" opens every step); a click wins for the
 * rest of the tab.
 */
export const ActionStepItem = memo(function ActionStepItem({
    step,
    defaultOpen,
    progress = null
}: {
    step: display.ActionStep;
    defaultOpen: boolean;
    progress?: TaskProgress | null;
}) {
    const t = useTranslations("polar");
    const id = useId();
    const [open, toggle] = useRememberedOpen(`step:${step.id}`, defaultOpen);
    const words = rowWords(t, step);
    // Opened, the body shows the command whole: the line does not say it twice.
    const shown =
        open && words.target && "code" in words.target && step.family === "command"
            ? { ...words, target: null }
            : words;
    const title = [
        words.label,
        words.target?.whole,
        words.result,
        display.isLive(step) ? null : stepTime(t, step.ms)
    ]
        .filter(Boolean)
        .join(" - ");
    return (
        <li className="min-w-0 list-none">
            <div
                className={cn(
                    "min-w-0 rounded-md border",
                    open ? "border-border bg-background" : "border-transparent"
                )}
            >
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={id}
                    onClick={toggle}
                    title={title}
                    className={cn(
                        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-start text-xs text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:min-h-11",
                        open && "text-foreground",
                        step.state === "failed" && "text-danger-ink"
                    )}
                >
                    <span className="text-foreground-subtle">{FAMILY_ICONS[step.family]}</span>
                    <span
                        className={cn(
                            "min-w-0 truncate",
                            shown.target === null ? "flex-1" : "max-w-[45%] shrink-0"
                        )}
                    >
                        {shown.label}
                    </span>
                    {shown.target === null ? null : <TargetMark target={shown.target} />}
                    {shown.result ? (
                        <span className="shrink-0 text-[11px] tabular-nums text-foreground-subtle">
                            {shown.result}
                        </span>
                    ) : null}
                    {step.family === "command" ? <CommandFacts step={step} /> : null}
                    <StateMark state={step.state} />
                    <ChevronRight
                        className={cn(
                            ICON,
                            "text-foreground-subtle transition-transform duration-fast motion-reduce:transition-none",
                            open && "rotate-90"
                        )}
                        aria-hidden
                    />
                </button>
                {open ? (
                    <div id={id} className="flex min-w-0 flex-col gap-2 border-t border-border p-2">
                        <ActionEffect step={step} progress={progress} />
                    </div>
                ) : null}
            </div>
        </li>
    );
});

// ---------------------------------------------------------------------------
// A group

function GroupElapsed({ group, live }: { group: display.ActionGroup; live: boolean }) {
    const t = useTranslations("polar");
    // One shared ticker, and only while this group runs.
    const now = useActionNow(live);
    const start = display.groupStart(group);
    const ms = live ? (start === null ? null : now - start) : display.groupElapsed(group);
    if (ms === null) return null;
    return (
        <span className="shrink-0 text-[11px] tabular-nums text-foreground-subtle">
            {display.formatElapsed(t, ms)}
        </span>
    );
}

function StepPages({
    group,
    defaultOpen,
    progressOf
}: {
    group: display.ActionGroup;
    defaultOpen: boolean;
    progressOf?: (step: display.ActionStep) => TaskProgress | null;
}) {
    const t = useTranslations("polar");
    const [pages, more] = useReducer((value: number) => value + 1, 1);
    const shown = group.steps.slice(0, pages * STEPS_PAGE);
    const left = group.steps.length - shown.length;
    return (
        <>
            {shown.map((step) => (
                <ActionStepItem
                    key={step.id}
                    step={step}
                    defaultOpen={defaultOpen}
                    progress={progressOf?.(step) ?? null}
                />
            ))}
            {left > 0 ? (
                <li className="list-none">
                    <button
                        type="button"
                        onClick={more}
                        className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                    >
                        {t("actionDisplay.steps.more", { count: Math.min(left, STEPS_PAGE) })}
                    </button>
                </li>
            ) : null}
        </>
    );
}

export interface ActionGroupViewProps {
    readonly group: display.ActionGroup;
    /** Open unless the person chose otherwise: Polar Code's "detailed". */
    readonly defaultOpen: boolean;
    /** The line, when the caller says it better than the group's count. */
    readonly summary?: string;
    /** A subagent's live state, for the steps that launched one. */
    readonly progressOf?: (step: display.ActionStep) => TaskProgress | null;
    /** What the opened group shows instead of its steps (Polar's chat draws
     *  its subagents as cards of their own). */
    readonly children?: ReactNode;
}

function ActionGroupViewBase({
    group,
    defaultOpen,
    summary,
    progressOf,
    children
}: ActionGroupViewProps) {
    const t = useTranslations("polar");
    const join = useJoin();
    const id = useId();
    const [open, toggle] = useRememberedOpen(`group:${group.id}`, defaultOpen);
    const state = display.groupState(group);
    const live = state === "running" || state === "waiting";
    const said = summary ?? display.groupSummary(t, group, (step) => stepLine(t, step), join);
    const failed = group.steps.filter((step) => step.state === "failed").length;
    const single = group.steps.length === 1 ? group.steps[0]! : null;
    return (
        <div className="min-w-0" data-action-group={group.family}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={id}
                onClick={toggle}
                title={said}
                className={cn(
                    "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-start text-xs text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:min-h-11",
                    open && "text-foreground"
                )}
            >
                <StateIcon state={state} family={group.family} />
                <span className={cn("min-w-0 truncate", live && "polar-shimmer")}>{said}</span>
                {state === "waiting" ? (
                    <span className="shrink-0 text-[11px] text-warning-ink">
                        {t("actionDisplay.state.waiting")}
                    </span>
                ) : null}
                {failed > 0 ? (
                    <span className="shrink-0 text-[11px] text-danger-ink">
                        {t("actionDisplay.failed", { count: failed })}
                    </span>
                ) : null}
                <GroupElapsed group={group} live={live} />
                <ChevronRight
                    className={cn(
                        ICON,
                        "transition-transform duration-fast motion-reduce:transition-none",
                        open && "rotate-90"
                    )}
                    aria-hidden
                />
            </button>
            {open ? (
                children !== undefined ? (
                    <div
                        id={id}
                        className="mt-1 flex min-w-0 flex-col gap-1.5 border-s border-border ps-3"
                    >
                        {children}
                    </div>
                ) : single ? (
                    <div
                        id={id}
                        className="mt-1 flex min-w-0 flex-col gap-2 border-s border-border ps-3"
                    >
                        <ActionEffect step={single} progress={progressOf?.(single) ?? null} />
                    </div>
                ) : (
                    <ol
                        id={id}
                        className="mt-1 flex min-w-0 flex-col gap-0.5 border-s border-border ps-2"
                    >
                        <StepPages
                            group={group}
                            defaultOpen={defaultOpen}
                            progressOf={progressOf}
                        />
                    </ol>
                )
            ) : null}
        </div>
    );
}

/** A group, drawn again only when what it shows changed. A caller that
 *  passes `children` or `progressOf` draws it with every change of those. */
export const ActionGroupView = memo(
    ActionGroupViewBase,
    (before, after) =>
        before.defaultOpen === after.defaultOpen &&
        before.summary === after.summary &&
        before.children === after.children &&
        before.progressOf === after.progressOf &&
        (before.group === after.group ||
            display.groupSignature(before.group) === display.groupSignature(after.group))
);

/** One line of a timeline: a group, or anything else the thread says
 *  between them, drawn only when it is within the window. */
export interface TimelineItem {
    readonly key: string;
    /** How many steps it holds, for "Show 120 earlier steps". */
    readonly steps: number;
    readonly render: () => ReactNode;
}

/**
 * A run of groups, the latest `GROUPS_PAGE` drawn and the earlier offered a
 * page at a time, so a session of thousands of steps opens at once.
 */
export function ActionTimeline({ items }: { items: readonly TimelineItem[] }) {
    const t = useTranslations("polar");
    const [pages, more] = useReducer((value: number) => value + 1, 1);
    const from = Math.max(0, items.length - pages * GROUPS_PAGE);
    let earlier = 0;
    for (let index = 0; index < from; index++) earlier += items[index]!.steps;
    return (
        <div className="flex min-w-0 flex-col gap-0.5">
            {from > 0 ? (
                <button
                    type="button"
                    onClick={more}
                    className="self-start rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                >
                    {t("actionDisplay.steps.earlier", { count: Math.max(earlier, from) })}
                </button>
            ) : null}
            {items.slice(from).map((item) => (
                <Fragment key={item.key}>{item.render()}</Fragment>
            ))}
        </div>
    );
}
