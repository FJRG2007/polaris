"use client";

import { RunState } from "../run-state";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { useEffect, useRef, useState, useTransition } from "react";
import { cancelRunAction, setAgentPauseAction, startRunAction, tryRunNowAction } from "../agent-actions";
import type { AgentPause } from "@/lib/agents/agent-pause";
import type { GithubInstallGap } from "@/lib/github-app-reach";
import { GithubAppGapNotice } from "@/components/github-app-gap";
import type { AgentRunView } from "@/lib/agents/agent-run-service";
import { Check, ExternalLink, Loader2, Pause, Play, Square, TriangleAlert } from "lucide-react";
import type { GateStepReport } from "@/lib/agents/agent-gate";
import { isTerminalRunState } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useDisplayFormat } from "@/components/display-format";
import { agentText, agentWord } from "@/lib/agents/words";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Select,
    Textarea,
    cn,
    pollWhileVisible
} from "@polaris/ui";

/**
 * Run history, and the one place a run is started by hand.
 *
 * A run's row links out to whatever it produced rather than restating it: the
 * pull request, the issue, or the workflow run. The agent writes its own account
 * of what it did into the pull request, which is where the person reviewing it is
 * already looking.
 */
/** How often a run that is still going is re-read. The gate reports a step at a
 *  time and a screen that only moved on reload would make a working pipeline
 *  look stuck. */
const REFRESH_MS = 5000;

export function RunsView({
    runs,
    selectedId,
    repos,
    pause,
    canManage
}: {
    runs: AgentRunView[];
    /** The run the address names, brought into view and marked. */
    selectedId: string | null;
    repos: string[];
    /** Whether automatic runs are paused, and why; null when they start as usual. */
    pause: AgentPause | null;
    canManage: boolean;
}) {
    const t = useTranslations("agents");
    const format = useDisplayFormat();
    const [trying, setTrying] = useState<string | null>(null);
    // Drawn at once, put back if the server refuses.
    const [paused, setPaused] = useState(pause);
    useEffect(() => setPaused(pause), [pause]);
    const [toggling, setToggling] = useState(false);
    const togglePause = () => {
        const before = paused;
        const next = !before;
        setPaused(next ? { reason: "manual", since: new Date().toISOString() } : null);
        setToggling(true);
        void runAction(() => setAgentPauseAction({ paused: next }), setError).then((result) => {
            setToggling(false);
            if (!result || result.error) setPaused(before);
            if (result?.error) setError(result.error);
        });
    };
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [, startTransition] = useTransition();
    const router = useRouter();
    const selectedRow = useRef<HTMLTableRowElement>(null);
    useEffect(() => {
        if (!selectedId) return;
        selectedRow.current?.scrollIntoView({ block: "center" });
        selectedRow.current?.focus({ preventScroll: true });
    }, [selectedId]);

    // Only while something is actually moving. A screen of finished runs polls
    // nothing.
    const live = runs.some((run) => !isTerminalRunState(run.state));
    useEffect(() => {
        if (!live) return;
        return pollWhileVisible(() => router.refresh(), REFRESH_MS);
    }, [live, router]);

    const cancel = (run: AgentRunView) => {
        startTransition(() => {
            void runAction(() => cancelRunAction({ runId: run.id }), setError);
        });
    };

    const tryNow = (run: AgentRunView) => {
        setTrying(run.id);
        void runAction(() => tryRunNowAction({ runId: run.id }), setError).then((result) => {
            setTrying(null);
            if (result?.error) setError(result.error);
            else router.refresh();
        });
    };

    return (
        <div className="space-y-4">
            {error ? <p className="text-sm text-danger">{error}</p> : null}

            {paused ? (
                <div
                    role="status"
                    className="flex flex-wrap items-center gap-3 rounded-lg border border-warning-edge bg-warning-soft px-4 py-3"
                >
                    <Pause className="size-4 shrink-0 text-warning-ink" />
                    <div className="min-w-0 flex-[1_1_16rem] text-sm">
                        <p className="font-medium text-foreground">{t("runs.paused.title")}</p>
                        <p className="text-muted-foreground">
                            {paused.reason === "credits"
                                ? t("runs.paused.credits")
                                : t("runs.paused.manual")}
                        </p>
                    </div>
                    {canManage ? (
                        <Button
                            className="ms-auto"
                            size="sm"
                            disabled={toggling}
                            onClick={togglePause}
                        >
                            <Play className="size-4 shrink-0" />
                            {t("runs.paused.resume")}
                        </Button>
                    ) : null}
                </div>
            ) : null}

            {repos.length > 0 || (canManage && !paused) ? (
                <div className="flex flex-wrap justify-end gap-2">
                    {canManage && !paused ? (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={toggling}
                            title={t("runs.paused.pauseHint")}
                            onClick={togglePause}
                        >
                            <Pause className="size-4 shrink-0" />
                            {t("runs.paused.pause")}
                        </Button>
                    ) : null}
                    {repos.length > 0 ? (
                        <Button size="sm" onClick={() => setStarting(true)}>
                            <Play className="size-4 shrink-0" />
                            {t("runs.start")}
                        </Button>
                    ) : null}
                </div>
            ) : null}

            <Card>
                <CardBody className="p-0">
                    {runs.length === 0 ? (
                        <p className="px-4 py-10 text-sm text-muted-foreground">{t("runs.none")}</p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[40rem] text-sm">
                                <thead className="text-start text-xs text-muted-foreground">
                                    <tr className="border-b border-white/5">
                                        <th className="w-full max-w-0 px-4 py-2 font-medium">
                                            {t("sessions.form.repository")}
                                        </th>
                                        <th className="whitespace-nowrap px-4 py-2 font-medium">
                                            {t("runs.startedBy")}
                                        </th>
                                        <th className="whitespace-nowrap px-4 py-2 font-medium">
                                            {t("runs.ranOn")}
                                        </th>
                                        <th className="whitespace-nowrap px-4 py-2 font-medium">
                                            {t("runs.state")}
                                        </th>
                                        <th className="px-4 py-2" />
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                    {runs.map((run) => (
                                        <tr
                                            key={run.id}
                                            ref={run.id === selectedId ? selectedRow : undefined}
                                            tabIndex={run.id === selectedId ? -1 : undefined}
                                            aria-current={run.id === selectedId ? "true" : undefined}
                                            className={cn(
                                                run.id === selectedId && "bg-muted outline-none"
                                            )}
                                        >
                                            <td className="w-full max-w-0 px-4 py-3">
                                                <div className="truncate">
                                                    <a
                                                        href={target(run)}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="hover:underline"
                                                    >
                                                        {run.repoFullName}
                                                        {run.prNumber
                                                            ? ` #${run.prNumber}`
                                                            : run.issueNumber
                                                              ? ` #${run.issueNumber}`
                                                              : ""}
                                                    </a>
                                                </div>
                                                {run.heldUntil ? (
                                                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                                        <span>
                                                            {t("runs.waitingLimit", {
                                                                time: format.dateTime(
                                                                    new Date(run.heldUntil)
                                                                )
                                                            })}
                                                        </span>
                                                        {canManage ? (
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                disabled={trying === run.id}
                                                                onClick={() => tryNow(run)}
                                                            >
                                                                {t("runs.tryNow")}
                                                            </Button>
                                                        ) : null}
                                                    </div>
                                                ) : run.error ? (
                                                    <p className="mt-1 text-xs text-danger">
                                                        {agentText(t, run.error)}
                                                    </p>
                                                ) : null}
                                                <GateSteps steps={run.gateSteps} />
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                                                {agentWord(t, "trigger", run.trigger)}
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                                                {/* The job itself, which is where the log is. Without
                                                    this, working out why a run failed meant finding the
                                                    repository, opening Actions and guessing which run
                                                    was ours. */}
                                                {jobUrl(run) ? (
                                                    <a
                                                        href={jobUrl(run) as string}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1 hover:underline"
                                                        title={t("runs.openJob")}
                                                    >
                                                        {agentWord(t, "execution", run.execution)}
                                                        <ExternalLink className="size-3 shrink-0" />
                                                    </a>
                                                ) : (
                                                    agentWord(t, "execution", run.execution)
                                                )}
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3">
                                                <RunState state={run.state} />
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3 text-end">
                                                {isTerminalRunState(run.state) ? null : (
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        aria-label={t("runs.stop")}
                                                        title={t("runs.stop")}
                                                        onClick={() => cancel(run)}
                                                    >
                                                        <Square className="size-4 shrink-0" />
                                                    </Button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </CardBody>
            </Card>

            {starting ? <StartRunDialog repos={repos} onClose={() => setStarting(false)} /> : null}
        </div>
    );
}

/**
 * What the quality gate is doing, under the run it belongs to.
 *
 * Shown as it happens rather than only once it is over: the gate can hold a push
 * for minutes, and a run that looks idle for that long reads as broken. A failed
 * step keeps what it said, because that is the thing somebody has to act on.
 */
function GateSteps({ steps }: { steps: GateStepReport[] }) {
    const t = useTranslations("agents");
    if (steps.length === 0) return null;
    return (
        <ul className="mt-1.5 space-y-1">
            {steps.map((step) => (
                <li key={`${step.step}-${step.at}`} className="text-xs">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                        {step.state === "running" ? (
                            <Loader2 className="size-3 shrink-0 animate-spin" />
                        ) : step.state === "passed" ? (
                            <Check className="size-3 shrink-0 text-success" />
                        ) : (
                            <TriangleAlert className="size-3 shrink-0 text-danger" />
                        )}
                        {step.step === "verify" ? t("runs.gate.verify") : t("runs.gate.review")}
                    </span>
                    {step.state === "failed" && step.detail ? (
                        <pre className="mt-1 max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md bg-surface/60 px-2 py-1 text-[0.6875rem] text-danger">
                            {step.detail}
                        </pre>
                    ) : null}
                </li>
            ))}
        </ul>
    );
}

/**
 * The job that ran it, when there is one to open.
 *
 * Null until GitHub's own run id is recorded, which happens on the run's first
 * call home - a job that died before that has nothing to link to, and a run on
 * the Polaris box has no GitHub job at all; both then read as plain text rather
 * than a link that goes nowhere.
 */
function jobUrl(run: AgentRunView): string | null {
    if (!run.githubRunId) return null;
    return `https://github.com/${run.repoFullName}/actions/runs/${run.githubRunId}`;
}

/** Where a run's work ended up. The pull request when there is one, else the
 *  issue, else the repository. */
function target(run: AgentRunView): string {
    const base = `https://github.com/${run.repoFullName}`;
    if (run.prNumber) return `${base}/pull/${run.prNumber}`;
    if (run.issueNumber) return `${base}/issues/${run.issueNumber}`;
    return base;
}

function StartRunDialog({ repos, onClose }: { repos: string[]; onClose: () => void }) {
    const t = useTranslations("agents");
    const tcommon = useTranslations("common");
    const [repoFullName, setRepoFullName] = useState(repos[0] ?? "");
    const [prompt, setPrompt] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [gap, setGap] = useState<GithubInstallGap | null>(null);
    const [pending, startTransition] = useTransition();

    const start = () => {
        startTransition(() => {
            void (async () => {
                setGap(null);
                const result = await runAction(
                    () => startRunAction({ repoFullName, prompt, issueNumber: null, mode: null }),
                    setError
                );
                if (result && !result.error) onClose();
                else if (result?.error) {
                    setGap(result.githubGap ?? null);
                    setError(result.githubGap ? null : result.error);
                }
            })();
        });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("runs.start")}</DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="space-y-1">
                        <label className="text-sm font-medium">
                            {t("sessions.form.repository")}
                        </label>
                        <Select
                            value={repoFullName}
                            onValueChange={(value) => {
                                setRepoFullName(value);
                                setGap(null);
                            }}
                            options={repos.map((name) => ({ value: name, label: name }))}
                        />
                    </div>
                    <div className="space-y-1">
                        <label className="text-sm font-medium">{t("runs.what")}</label>
                        <Textarea
                            rows={5}
                            value={prompt}
                            onChange={(event) => setPrompt(event.target.value)}
                            placeholder={t("runs.whatPlaceholder")}
                        />
                    </div>
                    {gap ? (
                        <GithubAppGapNotice gap={gap} checking={pending} onCheckAgain={start} />
                    ) : null}
                    {error ? <p className="text-sm text-danger">{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {tcommon("actions.cancel")}
                    </Button>
                    <Button
                        onClick={start}
                        disabled={!repoFullName || prompt.trim().length === 0 || pending}
                    >
                        {pending ? t("runs.starting") : t("sessions.form.submit")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
