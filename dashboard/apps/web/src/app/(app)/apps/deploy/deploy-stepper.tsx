"use client";

/**
 * Where a deploy is, drawn as its steps: queued, source, build, keep, start,
 * live. The track fills as it goes and each circle says what happened to its
 * step - done, running now, failed, not needed, or done with a caveat.
 *
 * Two sizes: the full one over a build log, with labels and timings, and a
 * compact row of segments for a deployment in a list, which asks the server for
 * the steps rather than for the whole log.
 */

import { cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import { Check, Loader2, Minus, TriangleAlert, X } from "lucide-react";
import type { DeployStep, DeployStepId, DeployStepState } from "@/lib/deploy/deploy-steps";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

const CIRCLE: Record<DeployStepState, string> = {
    done: "border-transparent bg-primary text-primary-foreground",
    current: "border-transparent bg-foreground text-background",
    failed: "border-transparent bg-danger-solid text-danger-foreground",
    warning: "border-transparent bg-warning-solid text-warning-foreground",
    skipped: "border-border bg-card text-foreground-subtle",
    pending: "border-border bg-card text-foreground-subtle"
};

const SEGMENT: Record<DeployStepState, string> = {
    done: "bg-primary",
    current: "bg-foreground animate-pulse",
    failed: "bg-danger-solid",
    warning: "bg-warning-solid",
    skipped: "bg-muted",
    pending: "bg-muted"
};

const STATE_WORD = {
    done: "steps.state.done",
    current: "steps.state.current",
    failed: "steps.state.failed",
    warning: "steps.state.warning",
    skipped: "steps.state.skipped",
    pending: "steps.state.pending"
} as const satisfies Record<DeployStepState, string>;

/** The step names the server writes, in the reader's language. The server names a
 *  step in English (`lib/deploy/deploy-steps.ts`); one it adds later still shows. */
const STEP_LABEL: Readonly<Record<string, NamespaceKey<"deployService">>> = {
    Queued: "steps.labels.queued",
    "Kept image": "steps.labels.keptImage",
    Clone: "steps.labels.clone",
    Pull: "steps.labels.pull",
    Source: "steps.labels.source",
    Build: "steps.labels.build",
    Keep: "steps.labels.keep",
    Start: "steps.labels.start",
    Check: "steps.labels.check",
    Live: "steps.labels.live"
};

/** A duration the way a stopwatch says it: 4.2s, 48s, 3m 05s. */
export function stepDuration(seconds: number): string {
    // i18n-ignore a duration in seconds
    if (seconds < 10) return `${seconds.toFixed(1)}s`;
    const whole = Math.round(seconds);
    // i18n-ignore a duration in seconds
    if (whole < 60) return `${whole}s`;
    // i18n-ignore a duration in minutes and seconds
    return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

export function stepLabel(label: string, t: NamespaceTranslator<"deployService">): string {
    const key = STEP_LABEL[label];
    return key ? t(key) : label;
}

function Glyph({ state }: { state: DeployStepState }) {
    if (state === "done") return <Check className="size-3.5" aria-hidden />;
    if (state === "current") return <Loader2 className="size-3.5 animate-spin" aria-hidden />;
    if (state === "failed") return <X className="size-3.5" aria-hidden />;
    if (state === "warning") return <TriangleAlert className="size-3" aria-hidden />;
    if (state === "skipped") return <Minus className="size-3" aria-hidden />;
    return <span className="size-1.5 rounded-full bg-foreground-subtle" aria-hidden />;
}

/**
 * The full stepper, for the top of a build log. Where the caller can show one
 * step's own part of the log, the steps that wrote one are buttons for it.
 */
export function DeployStepper({
    steps,
    readable,
    selected = null,
    onSelect
}: {
    steps: readonly DeployStep[];
    /** The steps with a part of the log to show. */
    readable?: ReadonlySet<DeployStepId>;
    selected?: DeployStepId | null;
    onSelect?: (id: DeployStepId | null) => void;
}) {
    const t = useTranslations("deployService");
    const last = steps.reduce((furthest, step, index) => (step.state !== "pending" ? index : furthest), 0);
    const progress = steps.length > 1 ? (last / (steps.length - 1)) * 100 : 0;
    return (
        <ol className="relative flex items-start justify-between gap-1 px-1 pb-1 pt-1" aria-label={t("steps.progress")}>
            {/* The track, behind the circles; each circle carries a ring the color
                of the card so the line stops cleanly at its edge. */}
            <span className="absolute start-4 end-4 top-[0.9rem] h-0.5 rounded-full bg-border" aria-hidden />
            <span
                className="absolute start-4 top-[0.9rem] h-0.5 rounded-full bg-primary transition-[width] duration"
                style={{ width: `calc((100% - 2rem) * ${progress / 100})` }}
                aria-hidden
            />
            {steps.map((step) => {
                const name = t("steps.aria", { step: stepLabel(step.label, t), state: t(STATE_WORD[step.state]) });
                const face = (
                    <>
                    <span
                        className={cn(
                            "flex size-6 items-center justify-center rounded-full border ring-4 ring-card",
                            CIRCLE[step.state]
                        )}
                    >
                        <Glyph state={step.state} />
                    </span>
                    <span
                        className={cn(
                            "max-w-full truncate text-[0.6875rem] font-medium",
                            step.state === "pending" || step.state === "skipped"
                                ? "text-foreground-subtle"
                                : step.state === "failed"
                                  ? "text-danger-ink"
                                  : "text-foreground"
                        )}
                    >
                        {stepLabel(step.label, t)}
                    </span>
                    <span className="h-3.5 text-[0.625rem] tabular-nums text-foreground-subtle">
                        {step.seconds !== undefined ? stepDuration(step.seconds) : ""}
                    </span>
                    </>
                );
                const column = "flex w-full min-w-0 flex-col items-center gap-1 text-center";
                return (
                    <li key={step.id} className="relative min-w-0 flex-1" aria-label={name}>
                        {onSelect && readable?.has(step.id) ? (
                            <button
                                type="button"
                                aria-pressed={selected === step.id}
                                aria-label={t("steps.show", { step: stepLabel(step.label, t) })}
                                title={t("steps.show", { step: stepLabel(step.label, t) })}
                                onClick={() => onSelect(selected === step.id ? null : step.id)}
                                className={cn(
                                    column,
                                    "rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&>span:nth-child(2)]:hover:underline",
                                    selected === step.id && "[&>span:nth-child(2)]:underline"
                                )}
                            >
                                {face}
                            </button>
                        ) : (
                            <div className={column}>{face}</div>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

/** A thin row of segments, one per step, for a deployment in a list. */
export function DeployStepSegments({ steps }: { steps: readonly DeployStep[] }) {
    const t = useTranslations("deployService");
    const current = steps.find((step) => step.state === "current" || step.state === "failed");
    return (
        <span className="inline-flex min-w-0 items-center gap-2">
            <span className="flex w-24 shrink-0 gap-0.5" aria-hidden>
                {steps.map((step) => (
                    <span key={step.id} className={cn("h-1 flex-1 rounded-full", SEGMENT[step.state])} />
                ))}
            </span>
            {current && (
                <span className={cn("truncate text-xs", current.state === "failed" ? "text-danger-ink" : "text-muted-foreground")}>
                    {stepLabel(current.label, t)}
                </span>
            )}
        </span>
    );
}

/**
 * Follow one deployment's steps while it is moving. Asks for the steps alone -
 * see the log route's `view=steps` - and stops once the deploy has settled.
 */
export function useDeploySteps(deploymentId: string, moving: boolean): DeployStep[] | null {
    const [steps, setSteps] = useState<DeployStep[] | null>(null);
    useEffect(() => {
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        async function poll(): Promise<void> {
            const response = await fetch(`/api/deploy/deployments/${deploymentId}/log?view=steps`, {
                cache: "no-store"
            }).catch(() => null);
            if (!active) return;
            if (response?.ok) {
                const data = (await response.json()) as { steps: DeployStep[] };
                setSteps(data.steps);
            }
            if (moving) timer = setTimeout(poll, 2000);
        }
        void poll();
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [deploymentId, moving]);
    return steps;
}
