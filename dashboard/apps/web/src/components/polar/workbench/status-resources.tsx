"use client";

/**
 * What the machine of the task on screen is using, read only while this is on
 * screen and the browser tab is visible. Opened, it reads each live task's
 * machine once, to see which one to pause.
 */

import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { Cpu, Pause } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { MachineAnswer, MachineView } from "@/lib/agents/machine/view";
import { MACHINE_PATH, useMachine } from "@/components/polar/machine/machine-section";
import { postLifecycle, readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

/** The most tasks whose machines are read at one opening. */
const LISTED = 8;

export interface LiveTask {
    readonly id: string;
    readonly title: string;
}

export function StatusResources({
    sessionId,
    live,
    onOpen
}: {
    sessionId: string;
    /** The tasks still running, as listed. */
    live: readonly LiveTask[];
    onOpen: (sessionId: string) => void;
}) {
    const t = useTranslations("polar");
    const { answer } = useMachine(sessionId);
    const [open, setOpen] = useState(false);
    const machine = answer?.kind === "machine" ? answer.machine : null;
    // Nothing to say for one that is not running or cannot be measured.
    if (!machine || machine.cpuPercent === null || machine.memoryBytes === null) return null;
    const listed = [
        ...live.filter((task) => task.id === sessionId),
        ...live.filter((task) => task.id !== sessionId)
    ].slice(0, LISTED);
    return (
        <ui.Popover open={open} onOpenChange={setOpen}>
            <ui.PopoverTrigger asChild>
                <button
                    type="button"
                    className="flex h-6 shrink-0 items-center gap-1 rounded px-1 tabular-nums hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    aria-label={`${t("bench.statusBar.machine")}: ${used(t, machine)}`}
                >
                    <Cpu className="size-3" aria-hidden />
                    {used(t, machine)}
                </button>
            </ui.PopoverTrigger>
            <ui.PopoverContent
                side="top"
                align="start"
                className="max-h-80 w-72 overflow-y-auto overscroll-contain p-1"
            >
                <ul aria-label={t("bench.statusBar.machine")}>
                    {listed.map((task) => (
                        <TaskMachine
                            key={task.id}
                            task={task}
                            onOpen={() => {
                                setOpen(false);
                                onOpen(task.id);
                            }}
                        />
                    ))}
                </ul>
            </ui.PopoverContent>
        </ui.Popover>
    );
}

function used(t: ReturnType<typeof useTranslations<"polar">>, machine: MachineView): string {
    return t("bench.statusBar.usedBy", {
        cpu: Math.round(machine.cpuPercent ?? 0),
        memory: core.formatBytes(machine.memoryBytes ?? 0)
    });
}

function TaskMachine({ task, onOpen }: { task: LiveTask; onOpen: () => void }) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [answer, setAnswer] = useState<MachineAnswer | null | "failed">(null);
    const [turn, setTurn] = useState(0);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let gone = false;
        readLifecycle<MachineAnswer | { error: string }>(MACHINE_PATH, { sessionId: task.id })
            .then((next) => {
                if (!gone) setAnswer("error" in next ? "failed" : next);
            })
            .catch(() => {
                if (!gone) setAnswer("failed");
            });
        return () => {
            gone = true;
        };
    }, [task.id, turn]);
    const machine = answer && answer !== "failed" && answer.kind === "machine" ? answer.machine : null;
    const pause = async () => {
        setBusy(true);
        const said = await postLifecycle<{ error?: string }>(MACHINE_PATH, {
            action: "pause",
            sessionId: task.id
        }).catch(() => ({ error: t("bench.sleepFailed") }));
        setBusy(false);
        toast.show({ title: said.error ?? t("bench.slept") });
        setTurn((now) => now + 1);
    };
    return (
        <li className="flex items-center gap-1 rounded-md px-1 py-1">
            <button
                type="button"
                onClick={onOpen}
                className="min-w-0 flex-1 rounded px-1 py-0.5 text-start hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
                <span className="block truncate text-[0.8125rem] text-foreground">
                    {task.title || t("board.untitled")}
                </span>
                {answer === null ? (
                    <ui.Skeleton className="h-3 w-32" />
                ) : (
                    <span className="block truncate text-[0.6875rem] tabular-nums text-muted-foreground">
                        {machine
                            ? [
                                  t(`machine.state.${machine.state}`),
                                  machine.memoryBytes === null ? null : used(t, machine),
                                  machine.diskBytes === null
                                      ? null
                                      : `${t("machine.disk")} ${core.formatBytes(machine.diskBytes)}`
                              ]
                                  .filter(Boolean)
                                  .join(" - ")
                            : t("code.unreachable")}
                    </span>
                )}
            </button>
            {machine?.can.pause && machine.state === "running" ? (
                <button
                    type="button"
                    disabled={busy}
                    aria-label={t("bench.sleep")}
                    title={t("bench.sleep")}
                    onClick={() => void pause()}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 [@media(pointer:coarse)]:size-11"
                >
                    <Pause className="size-3.5" aria-hidden />
                </button>
            ) : null}
        </li>
    );
}
