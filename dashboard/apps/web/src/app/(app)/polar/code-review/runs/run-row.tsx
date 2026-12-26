"use client";

/**
 * One line of the list of runs, and the line that stands for several failures
 * with the same cause. What went wrong is one short sentence with the button
 * that fixes it; everything the provider said is behind the details.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { RunState } from "../run-state";
import type { Locale } from "@polaris/core";
import { repoPath } from "../repositories/[repoId]/sections";
import { isTerminalRunState } from "@polaris/core";
import { RelativeTime } from "@/components/relative-time";
import { RichText } from "@/components/rich-text/rich-text";
import { Badge, Button, cn, settingType } from "@polaris/ui";
import type { GateStepReport } from "@/lib/agents/agent-gate";
import { useDisplayFormat } from "@/components/display-format";
import { useAiProvidersHref } from "@/components/use-connections-href";
import { agentText, agentWord, knownAgentText } from "@/lib/agents/words";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import {
    Check,
    ChevronDown,
    ChevronRight,
    ExternalLink,
    Loader2,
    RotateCcw,
    Square,
    TriangleAlert
} from "lucide-react";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import { ACTIONS_CELL, ACTIONS_ROW, CELL } from "@/components/paged-list/paged-table";
import {
    runCause,
    runDuration,
    runFix,
    runJobUrl,
    runTarget,
    type ReviewRun,
    type RunEntry
} from "@/lib/code-review/run-list";

type AgentsT = ReturnType<typeof useTranslations<"agents">>;

/** "3 min, 12 sec" in the reader's language: the two largest units that say something. */
export function runLength(ms: number, locale: Locale): string {
    const seconds = Math.max(0, Math.round(ms / 1000));
    const parts = [
        ["hour", Math.floor(seconds / 3600)],
        ["minute", Math.floor((seconds % 3600) / 60)],
        ["second", seconds % 60]
    ] as const;
    const first = parts.findIndex(([, value]) => value > 0);
    const kept = (first < 0 ? parts.slice(2) : parts.slice(first, first + 2)).filter(
        ([, value], index) => value > 0 || index === 0
    );
    return kept
        .map(([unit, value]) =>
            new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(
                value
            )
        )
        .join(" ");
}

/** Why it failed, in one sentence. */
export function causeText(t: AgentsT, run: ReviewRun): string | null {
    const cause = runCause(run);
    if (cause === null) return null;
    // Polaris's own sentences are already the short answer.
    const own = cause === "other" && run.error ? knownAgentText(t, run.error) : null;
    if (own) return own;
    return t(`runs.cause.${cause}`, {
        provider: run.provider?.name ?? t("runs.cause.provider"),
        model: run.model
    });
}

export interface RunRowActions {
    readonly canManage: boolean;
    /** A button of this run was pressed and has not been answered. */
    readonly busy: boolean;
    readonly onRetry: (run: ReviewRun) => void;
    readonly onStop: (run: ReviewRun) => void;
    /** Start a run waiting for a plan limit now. */
    readonly onTryNow: (run: ReviewRun) => void;
}

/** The button that fixes a failure: a page to open, or doing it again. */
function FixButton({
    run,
    group = false,
    actions
}: {
    run: ReviewRun;
    group?: boolean;
    actions: RunRowActions;
}) {
    const t = useTranslations("agents");
    const keysHref = useAiProvidersHref();
    const cause = runCause(run);
    if (!actions.canManage || cause === null) return null;
    const fix = runFix(cause);
    if (fix === "credit" && run.provider?.topUpUrl)
        return (
            <Button asChild size="sm" variant="secondary">
                <a href={run.provider.topUpUrl} target="_blank" rel="noreferrer">
                    {t("runs.fix.credit")}
                    <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                </a>
            </Button>
        );
    if (fix === "credit" || fix === "key")
        return (
            <Button asChild size="sm" variant="secondary">
                <Link href={keysHref}>{t("runs.fix.key")}</Link>
            </Button>
        );
    if (fix === "model")
        return (
            <Button asChild size="sm" variant="secondary">
                <Link href={repoPath(run.repoId, "model")}>{t("runs.fix.model")}</Link>
            </Button>
        );
    return (
        <Button
            size="sm"
            variant="secondary"
            disabled={actions.busy}
            onClick={() => actions.onRetry(run)}
        >
            {group ? t("runs.fix.retryLatest") : t("runs.fix.retry")}
        </Button>
    );
}

export function RunGroupRow({
    entry,
    span,
    rowProps,
    actions,
    onToggle
}: {
    entry: Extract<RunEntry, { kind: "group" }>;
    span: number;
    rowProps: VirtualRowProps;
    actions: RunRowActions;
    onToggle: () => void;
}) {
    const t = useTranslations("agents");
    const sentence = causeText(t, entry.run) ?? "";
    return (
        <tr {...rowProps} className="border-t border-border">
            <td colSpan={span} className={CELL}>
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                    <button
                        type="button"
                        aria-expanded={entry.open}
                        onClick={onToggle}
                        className="flex min-w-0 flex-[1_1_16rem] items-center gap-2 text-start"
                    >
                        {entry.open ? (
                            <ChevronDown className="size-4 shrink-0" aria-hidden />
                        ) : (
                            <ChevronRight
                                className="size-4 shrink-0 rtl:-scale-x-100"
                                aria-hidden
                            />
                        )}
                        <span className="min-w-0 break-words font-medium">
                            {t(entry.more ? "runs.groupMore" : "runs.group", {
                                count: entry.count,
                                cause: sentence
                            })}
                        </span>
                    </button>
                    <span className={cn(settingType.hint, "whitespace-nowrap")}>
                        <RelativeTime iso={entry.run.createdAt} />
                    </span>
                    <FixButton run={entry.run} group actions={actions} />
                </div>
            </td>
        </tr>
    );
}

export function RunRow({
    run,
    nested,
    open,
    now,
    rowProps,
    actions,
    onToggle
}: {
    run: ReviewRun;
    /** Drawn under the heading of its group. */
    nested: boolean;
    open: boolean;
    now: number;
    rowProps: VirtualRowProps;
    actions: RunRowActions;
    onToggle: () => void;
}) {
    const t = useTranslations("agents");
    const locale = useLocale();
    const format = useDisplayFormat();
    const cause = causeText(t, run);
    const length = runDuration(run, now);
    const job = runJobUrl(run);
    const title = run.title ?? (run.number === null ? run.repoFullName : null);
    const over = isTerminalRunState(run.state);
    const again = actions.canManage && (run.state === "failed" || run.state === "cancelled");
    // A failure whose fix is trying again already has that button.
    const failure = runCause(run);
    const showAgain = again && (failure === null || runFix(failure) !== "retry");
    const details = Boolean(run.error) || run.gateSteps.length > 0;
    const where = run.poolName ?? agentWord(t, "execution", run.execution);
    return (
        <tr {...rowProps} className="border-t border-border align-top">
            <td className={cn("w-full max-w-0 px-3 py-2", nested && "ps-9")}>
                <a
                    href={runTarget(run)}
                    target="_blank"
                    rel="noreferrer"
                    title={title ?? undefined}
                    className="flex min-w-0 items-baseline gap-1.5 hover:underline"
                >
                    {run.number === null ? null : (
                        <span className="shrink-0 text-muted-foreground">#{run.number}</span>
                    )}
                    <span className="min-w-0 truncate font-medium">
                        {title ?? t(run.isPull ? "runs.pull" : "runs.issue")}
                    </span>
                </a>
                <p className={cn(settingType.hint, "truncate")} title={run.repoFullName}>
                    {agentWord(t, "trigger", run.trigger)} · {run.repoFullName}
                    {/* Where the model's own column does not fit. */}
                    <span className="xl:hidden">
                        {" · "}
                        {run.accountName ? `${run.model}, ${run.accountName}` : run.model}
                    </span>
                </p>
                {cause && !nested ? (
                    <p className={cn(settingType.small, "break-words text-danger")}>{cause}</p>
                ) : null}
                {run.heldUntil ? (
                    <div
                        className={cn(
                            settingType.hint,
                            "mt-1 flex flex-wrap items-center gap-2"
                        )}
                    >
                        <span>
                            {t("runs.waitingLimit", {
                                time: format.dateTime(new Date(run.heldUntil))
                            })}
                        </span>
                        {actions.canManage ? (
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={actions.busy}
                                onClick={() => actions.onTryNow(run)}
                            >
                                {t("runs.tryNow")}
                            </Button>
                        ) : null}
                    </div>
                ) : null}
                {/* Each column that has no room says it here instead. */}
                <div
                    className={cn(
                        settingType.hint,
                        "mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 lg:hidden"
                    )}
                >
                    <span className="inline-flex sm:hidden">
                        <RunState state={run.state} />
                    </span>
                    <span className="sm:hidden">
                        <RelativeTime iso={run.createdAt} />
                    </span>
                    {length === null ? null : (
                        <span className="whitespace-nowrap md:hidden">
                            {runLength(length, locale)}
                        </span>
                    )}
                    <RunPlace where={where} job={job} />
                    {cause && !nested ? (
                        <span className="inline-flex sm:hidden">
                            <FixButton run={run} actions={actions} />
                        </span>
                    ) : null}
                </div>
                {open && details ? (
                    <div className="mt-2 flex min-w-0 flex-col gap-2">
                        <GateSteps steps={run.gateSteps} />
                        {run.error ? (
                            <div className="max-h-80 min-w-0 overflow-auto overscroll-contain rounded-md border border-border px-3 py-2">
                                <RichText
                                    value={agentText(t, run.error)}
                                    remoteImages={false}
                                    className={cn(
                                        settingType.body,
                                        "min-w-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
                                    )}
                                />
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </td>
            <Cell className="hidden lg:table-cell">
                <RunPlace where={where} job={job} />
            </Cell>
            <td className="hidden whitespace-nowrap px-3 py-2 sm:table-cell">
                <RunState state={run.state} />
            </td>
            <Cell className="hidden sm:table-cell">
                <RelativeTime iso={run.createdAt} />
            </Cell>
            <Cell className="hidden md:table-cell">
                {length === null ? "-" : runLength(length, locale)}
            </Cell>
            <Cell className="hidden xl:table-cell">
                <span className="block max-w-[12rem] truncate" title={run.model}>
                    {run.model}
                </span>
                {run.accountName ? (
                    <span
                        className={cn(settingType.hint, "block max-w-[12rem] truncate")}
                        title={run.accountName}
                    >
                        {run.accountName}
                    </span>
                ) : null}
            </Cell>
            <td className={cn(ACTIONS_CELL, "align-top")}>
                <div className={ACTIONS_ROW}>
                    {cause && !nested ? (
                        <span className="hidden sm:inline-flex">
                            <FixButton run={run} actions={actions} />
                        </span>
                    ) : null}
                    {showAgain || (nested && again) ? (
                        <IconAction
                            label={t("runs.fix.retry")}
                            disabled={actions.busy}
                            onClick={() => actions.onRetry(run)}
                        >
                            <RotateCcw className="size-4 shrink-0" />
                        </IconAction>
                    ) : null}
                    {!over && actions.canManage ? (
                        <IconAction
                            label={t("runs.stop")}
                            disabled={actions.busy}
                            onClick={() => actions.onStop(run)}
                        >
                            <Square className="size-4 shrink-0" />
                        </IconAction>
                    ) : null}
                    {details ? (
                        <IconAction
                            label={open ? t("runs.hideDetails") : t("runs.showDetails")}
                            expanded={open}
                            onClick={onToggle}
                        >
                            <ChevronDown
                                className={cn(
                                    "size-4 shrink-0 transition-transform",
                                    open && "rotate-180"
                                )}
                            />
                        </IconAction>
                    ) : null}
                </div>
            </td>
        </tr>
    );
}

/** Where it ran, opening the job itself when there is one: that is where the whole log is. */
function RunPlace({ where, job }: { where: string; job: string | null }) {
    const t = useTranslations("agents");
    if (!job)
        return (
            <span className="block max-w-[10rem] truncate" title={where}>
                {where}
            </span>
        );
    return (
        <a
            href={job}
            target="_blank"
            rel="noreferrer"
            title={t("runs.openJob")}
            className="inline-flex max-w-[10rem] items-center gap-1 hover:underline"
        >
            <span className="truncate">{where}</span>
            <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
    );
}

function Cell({ className, children }: { className?: string; children: ReactNode }) {
    return (
        <td className={cn("whitespace-nowrap px-3 py-2 text-muted-foreground", className)}>
            {children}
        </td>
    );
}

function IconAction({
    label,
    expanded,
    disabled,
    onClick,
    children
}: {
    label: string;
    expanded?: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            aria-expanded={expanded}
            disabled={disabled}
            onClick={onClick}
        >
            {children}
        </Button>
    );
}

/**
 * What the quality gate did, under the run it belongs to. A failed step keeps
 * what it said, because that is the thing somebody has to act on.
 */
function GateSteps({ steps }: { steps: readonly GateStepReport[] }) {
    const t = useTranslations("agents");
    if (steps.length === 0) return null;
    return (
        <ul className="flex flex-col gap-1">
            {steps.map((step) => (
                <li key={`${step.step}-${step.at}`} className={settingType.small}>
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                        {step.state === "running" ? (
                            <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
                        ) : step.state === "passed" ? (
                            <Check className="size-3 shrink-0 text-success" aria-hidden />
                        ) : (
                            <TriangleAlert className="size-3 shrink-0 text-danger" aria-hidden />
                        )}
                        {step.step === "verify" ? t("runs.gate.verify") : t("runs.gate.review")}
                        {step.state === "running" ? (
                            <Badge variant="neutral">{agentWord(t, "runState", "running")}</Badge>
                        ) : null}
                    </span>
                    {step.state === "failed" && step.detail ? (
                        <pre
                            className={cn(
                                settingType.small,
                                "mt-1 max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md bg-surface/60 px-2 py-1 text-danger"
                            )}
                        >
                            {step.detail}
                        </pre>
                    ) : null}
                </li>
            ))}
        </ul>
    );
}
