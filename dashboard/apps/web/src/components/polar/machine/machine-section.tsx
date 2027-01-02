"use client";

/**
 * The machine a Code session runs on, in its details: what it uses against its
 * limit, its ports, and pausing, resuming and resizing it. Asked for only while
 * the details are open and the tab is on screen.
 */

import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { ExternalLink, Pause, Play } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { MachineAnswer, MachineView } from "@/lib/agents/machine/view";
import { MACHINE_SIZES, SIZE_SHAPES, type SizeChoice } from "@/lib/agents/machine/size";
import { SharedPorts } from "@/components/polar/machine/shared-ports";
import { MachineCacheList } from "@/components/polar/machine/machine-caches";
import { MachineProcessList } from "@/components/polar/machine/machine-processes";
import { postLifecycle, readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

export const MACHINE_PATH = "/api/polar/code/machine";
export const MACHINE_POLL_MS = 5_000;

const TOUCH = "[@media(pointer:coarse)]:h-11";

/** Ask for the panel now and every few seconds while it is on screen. */
export function useMachine(sessionId: string): {
    answer: MachineAnswer | null;
    error: string;
    refresh: () => Promise<void>;
} {
    const t = useTranslations("polar");
    const [answer, setAnswer] = useState<MachineAnswer | null>(null);
    const [error, setError] = useState("");
    const refresh = useCallback(async () => {
        try {
            const next = await readLifecycle<MachineAnswer | { error: string }>(MACHINE_PATH, { sessionId });
            if ("error" in next) setError(next.error);
            else {
                setAnswer(next);
                setError("");
            }
        } catch {
            setError(t("machine.errors.unreadable"));
        }
    }, [sessionId, t]);
    useEffect(() => {
        let busy = false;
        // A slow server is not asked again while it is still answering.
        const read = () => {
            if (busy) return;
            busy = true;
            void refresh().finally(() => (busy = false));
        };
        read();
        return ui.pollWhileVisible(read, MACHINE_POLL_MS);
    }, [refresh]);
    return { answer, error, refresh };
}

/** One press on the machine, its refusal said in a toast. */
export function useMachineAction(refresh: () => Promise<void>) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [busy, setBusy] = useState("");
    const run = useCallback(
        async (body: { action: string } & Record<string, unknown>, done?: string): Promise<boolean> => {
            setBusy(body.action);
            try {
                const answer = await postLifecycle<{ error?: string }>(MACHINE_PATH, body);
                if (answer.error) {
                    toast.show({ title: answer.error });
                    return false;
                }
                if (done) toast.show({ title: done });
                await refresh();
                return true;
            } catch {
                toast.show({ title: t("machine.errors.failed") });
                return false;
            } finally {
                setBusy("");
            }
        },
        [refresh, t, toast]
    );
    return { busy, run };
}

export function duration(seconds: number): { hours: number; minutes: number } {
    return { hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60) };
}

function gigabytes(memoryMb: number): string {
    return String(Math.round((memoryMb / 1024) * 10) / 10);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-end">{children}</dd>
        </>
    );
}

function Meter({ label, value, percent }: { label: string; value: string; percent: number | null }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                <span className="shrink-0 text-muted-foreground">{label}</span>
                <span className="min-w-0 truncate tabular-nums" title={value}>
                    {value}
                </span>
            </div>
            <ui.ProgressBar
                // Nothing measured draws empty, not as work in progress.
                value={percent ?? 0}
                animated={false}
                tone={percent !== null && percent > 90 ? "warning" : undefined}
                aria-label={label}
            />
        </div>
    );
}

export function MachineSection({
    sessionId,
    children
}: {
    sessionId: string;
    /** More buttons beside pause, told what this machine can do. */
    children?: (can: MachineView["can"]) => ReactNode;
}) {
    const t = useTranslations("polar");
    const { answer, error, refresh } = useMachine(sessionId);
    const { busy, run } = useMachineAction(refresh);

    return (
        <section className="flex min-w-0 flex-col gap-2 border-b border-border pb-4">
            <div className="flex min-w-0 items-center justify-between gap-2">
                <h3 className="truncate text-[0.8125rem] font-semibold">{t("machine.title")}</h3>
                {answer?.kind === "machine" ? (
                    <ui.Badge variant={answer.machine.state === "running" ? "success" : "neutral"}>
                        {t(`machine.state.${answer.machine.state}`)}
                    </ui.Badge>
                ) : null}
            </div>
            {error ? <p className="text-xs text-danger">{error}</p> : null}
            {!answer ? (
                error ? null : (
                    <div className="flex flex-col gap-2" aria-busy="true" aria-label={t("machine.loading")}>
                        <ui.Skeleton className="h-4 w-full" />
                        <ui.Skeleton className="h-4 w-2/3" />
                        <ui.Skeleton className="h-4 w-5/6" />
                    </div>
                )
            ) : answer.kind === "none" ? (
                <p className="text-xs text-muted-foreground">{t("machine.none")}</p>
            ) : answer.kind === "elsewhere" ? (
                <p className="text-xs text-muted-foreground">
                    {answer.place === "computer"
                        ? t("machine.onComputer")
                        : t("machine.onServer", { server: answer.server ?? "" })}
                </p>
            ) : (
                <>
                    <Machine machine={answer.machine} />
                    <SharedPorts
                        sessionId={sessionId}
                        machine={answer.machine}
                        path={MACHINE_PATH}
                        refresh={refresh}
                    />
                    {answer.machine.state === "running" ? (
                        <>
                            <MachineProcessList sessionId={sessionId} />
                            <MachineCacheList sessionId={sessionId} />
                        </>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {answer.machine.state === "paused" ? (
                            <ui.Button
                                size="sm"
                                className={TOUCH}
                                disabled={Boolean(busy) || !answer.machine.can.pause}
                                onClick={() => void run({ action: "resume", sessionId })}
                            >
                                <Play className="size-4" aria-hidden />
                                {t("machine.resume")}
                            </ui.Button>
                        ) : answer.machine.can.pause ? (
                            <ui.Button
                                variant="outline"
                                size="sm"
                                className={TOUCH}
                                disabled={Boolean(busy)}
                                onClick={() => void run({ action: "pause", sessionId })}
                            >
                                <Pause className="size-4" aria-hidden />
                                {t("machine.pause")}
                            </ui.Button>
                        ) : null}
                        {children?.(answer.machine.can)}
                    </div>
                    {answer.machine.state === "paused" ? (
                        <p className="text-xs text-muted-foreground">{t("machine.pausedHint")}</p>
                    ) : null}
                    {answer.machine.can.resize ? (
                        <SizePicker
                            key={`${answer.machine.size.size}:${answer.machine.size.cpus}:${answer.machine.size.memoryMb}`}
                            machine={answer.machine}
                            busy={Boolean(busy)}
                            onApply={(size) =>
                                void run({ action: "resize", sessionId, size }, t("machine.size.applied"))
                            }
                        />
                    ) : null}
                </>
            )}
        </section>
    );
}

function Machine({ machine }: { machine: MachineView }) {
    const t = useTranslations("polar");
    const running = machine.runningSeconds === null ? null : duration(machine.runningSeconds);
    const cores = String(machine.limit.cpus);
    const memoryLimit = gigabytes(machine.limit.memoryMb);
    const memoryPercent =
        machine.memoryBytes === null ? null : (machine.memoryBytes / (machine.limit.memoryMb * 1024 * 1024)) * 100;
    const cpuPercent = machine.cpuPercent === null ? null : machine.cpuPercent / machine.limit.cpus;
    return (
        <>
            <div className="flex min-w-0 flex-col gap-2">
                <Meter
                    label={t("machine.cpu")}
                    percent={cpuPercent}
                    value={
                        cpuPercent === null
                            ? t("machine.cpuLimit", { cores })
                            : t("machine.cpuUse", { percent: String(Math.round(cpuPercent)), cores })
                    }
                />
                <Meter
                    label={t("machine.memory")}
                    percent={memoryPercent}
                    value={
                        machine.memoryBytes === null
                            ? t("machine.memoryLimit", { limit: memoryLimit })
                            : t("machine.memoryUse", { used: core.formatBytes(machine.memoryBytes), limit: memoryLimit })
                    }
                />
            </div>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                <Fact label={t("machine.server")}>
                    <span title={machine.server ?? undefined}>{machine.server ?? t("machine.thisServer")}</span>
                </Fact>
                <Fact label={t("machine.builtFrom")}>
                    <span title={machine.builtFrom ?? undefined}>{machine.builtFrom ?? t("machine.standard")}</span>
                </Fact>
                {machine.diskBytes !== null ? (
                    <Fact label={t("machine.disk")}>{core.formatBytes(machine.diskBytes)}</Fact>
                ) : null}
                {running ? (
                    <Fact label={t("machine.runningFor")}>
                        {t("machine.duration", { hours: String(running.hours), minutes: String(running.minutes) })}
                    </Fact>
                ) : null}
            </dl>
            {machine.state === "running" ? (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground">{t("machine.ports")}</span>
                    {machine.ports.length === 0 ? (
                        <span className="text-muted-foreground">{t("machine.noPorts")}</span>
                    ) : (
                        machine.ports.map((entry) => (
                            <a
                                key={entry.port}
                                href={entry.href}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 tabular-nums hover:bg-card-hover [@media(pointer:coarse)]:py-2"
                            >
                                {entry.port}
                                <ExternalLink className="size-3" aria-hidden />
                            </a>
                        ))
                    )}
                </div>
            ) : null}
        </>
    );
}

export function SizeFields({
    choice,
    cpus,
    memory,
    ceiling,
    onChoice,
    onCpus,
    onMemory
}: {
    choice: SizeChoice;
    cpus: string;
    memory: string;
    ceiling: { cpus: number; memoryMb: number } | null;
    onChoice: (value: SizeChoice) => void;
    onCpus: (value: string) => void;
    onMemory: (value: string) => void;
}) {
    const t = useTranslations("polar");
    const fits = (name: (typeof MACHINE_SIZES)[number]) =>
        !ceiling || (SIZE_SHAPES[name].cpus <= ceiling.cpus && SIZE_SHAPES[name].memoryMb <= ceiling.memoryMb);
    return (
        <>
            <ui.Select
                aria-label={t("machine.size.label")}
                // The picker has no empty value of its own.
                value={choice || "default"}
                onValueChange={(value) => onChoice(value === "default" ? "" : (value as SizeChoice))}
                options={[
                    { value: "default", label: t("machine.size.default") },
                    ...MACHINE_SIZES.map((name) => ({
                        value: name,
                        disabled: !fits(name),
                        label: t(`machine.size.${name}`, {
                            cores: String(SIZE_SHAPES[name].cpus),
                            memory: gigabytes(SIZE_SHAPES[name].memoryMb)
                        })
                    })),
                    { value: "custom", label: t("machine.size.custom") }
                ]}
            />
            {choice === "custom" ? (
                <div className="grid grid-cols-2 gap-2">
                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                        {t("machine.size.cores")}
                        <ui.Input
                            type="number"
                            inputMode="decimal"
                            min={0.25}
                            step={0.25}
                            max={ceiling?.cpus}
                            value={cpus}
                            onChange={(event) => onCpus(event.target.value)}
                        />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                        {t("machine.size.memory")}
                        <ui.Input
                            type="number"
                            inputMode="decimal"
                            min={0.5}
                            step={0.5}
                            max={ceiling ? ceiling.memoryMb / 1024 : undefined}
                            value={memory}
                            onChange={(event) => onMemory(event.target.value)}
                        />
                    </label>
                </div>
            ) : null}
        </>
    );
}

/** The typed fields as the size to send, or null while they are not one. */
export function typedSize(
    choice: SizeChoice,
    cpus: string,
    memory: string
): { size: SizeChoice; cpus: number | null; memoryMb: number | null } | null {
    if (choice !== "custom") return { size: choice, cpus: null, memoryMb: null };
    const cores = Number(cpus);
    const memoryMb = Math.round(Number(memory) * 1024);
    if (!(cores >= 0.25) || !(memoryMb >= 512)) return null;
    return { size: choice, cpus: cores, memoryMb };
}

function SizePicker({
    machine,
    busy,
    onApply
}: {
    machine: MachineView;
    busy: boolean;
    onApply: (size: NonNullable<ReturnType<typeof typedSize>>) => void;
}) {
    const t = useTranslations("polar");
    const [choice, setChoice] = useState<SizeChoice>(machine.size.size);
    const [cpus, setCpus] = useState(String(machine.size.cpus ?? machine.limit.cpus));
    const [memory, setMemory] = useState(gigabytes(machine.size.memoryMb ?? machine.limit.memoryMb));
    const typed = typedSize(choice, cpus, memory);
    const over =
        choice === "custom" &&
        typed !== null &&
        ((typed.cpus ?? 0) > machine.ceiling.cpus || (typed.memoryMb ?? 0) > machine.ceiling.memoryMb);
    const changed =
        choice !== machine.size.size ||
        (choice === "custom" && (typed?.cpus !== machine.size.cpus || typed?.memoryMb !== machine.size.memoryMb));
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <span className="text-xs text-muted-foreground">{t("machine.size.label")}</span>
            <SizeFields
                choice={choice}
                cpus={cpus}
                memory={memory}
                ceiling={machine.ceiling}
                onChoice={setChoice}
                onCpus={setCpus}
                onMemory={setMemory}
            />
            {over ? (
                <p className="text-xs text-warning">
                    {t("machine.size.over", {
                        cores: String(machine.ceiling.cpus),
                        memory: gigabytes(machine.ceiling.memoryMb)
                    })}
                </p>
            ) : null}
            {changed ? (
                <ui.Button
                    size="sm"
                    className={ui.cn("self-start", TOUCH)}
                    disabled={busy || !typed}
                    onClick={() => typed && onApply(typed)}
                >
                    {t("machine.size.apply")}
                </ui.Button>
            ) : null}
        </div>
    );
}
