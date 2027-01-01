"use client";

/**
 * The processes of a session's machine, in its details: read when opened and
 * when asked again, never on a timer. Stopping one is asked first.
 */

import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { useCallback, useState } from "react";
import { RotateCcw, Square } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MACHINE_PATH, useMachineAction } from "./machine-section";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";
import type { MachineProcess, MachineProcesses } from "@/lib/agents/machine/processes";

const TOUCH = "[@media(pointer:coarse)]:size-11";

export function MachineProcessList({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [list, setList] = useState<MachineProcesses | null>(null);
    const [error, setError] = useState("");
    const [asking, setAsking] = useState<MachineProcess | null>(null);
    const read = useCallback(async () => {
        setError("");
        try {
            const next = await readLifecycle<MachineProcesses | { error: string }>(MACHINE_PATH, {
                sessionId,
                only: "processes"
            });
            if ("error" in next) setError(next.error);
            else setList(next);
        } catch {
            setError(t("machine.errors.unreadable"));
        }
    }, [sessionId, t]);
    const { busy, run } = useMachineAction(read);

    return (
        <div className="flex min-w-0 flex-col gap-1.5 text-xs">
            <div className="flex min-w-0 items-center gap-2">
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                    aria-expanded={open}
                    onClick={() => {
                        if (!open) void read();
                        setOpen(!open);
                    }}
                >
                    {t("machine.processes.open")}
                </ui.Button>
                {open ? (
                    <ui.Button
                        variant="ghost"
                        size="icon-sm"
                        className={TOUCH}
                        aria-label={t("machine.processes.refresh")}
                        onClick={() => void read()}
                    >
                        <RotateCcw className="size-3.5" aria-hidden />
                    </ui.Button>
                ) : null}
            </div>
            {!open ? null : error ? (
                <p className="text-danger">{error}</p>
            ) : !list ? (
                <ui.Skeleton className="h-16 w-full" />
            ) : (
                <>
                    {list.outOfMemory ? (
                        <p className="text-warning">
                            {t("machine.processes.oom", { count: list.outOfMemory })}
                        </p>
                    ) : null}
                    {list.processes.length === 0 ? (
                        <p className="text-muted-foreground">{t("machine.processes.none")}</p>
                    ) : (
                        <ul className="max-h-64 overflow-y-auto overscroll-contain">
                            {list.processes.map((entry) => (
                                <li key={entry.pid} className="flex min-w-0 items-center gap-2 py-0.5">
                                    <span className="w-12 shrink-0 tabular-nums text-muted-foreground">
                                        {entry.pid}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate font-mono">
                                        {entry.command}
                                    </span>
                                    <span className="shrink-0 tabular-nums text-muted-foreground">
                                        {core.formatBytes(entry.memoryBytes)}
                                    </span>
                                    <ui.Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ui.cn("shrink-0", TOUCH)}
                                        disabled={entry.pid < 2 || Boolean(busy)}
                                        aria-label={t("machine.processes.stop", { command: entry.command })}
                                        onClick={() => setAsking(entry)}
                                    >
                                        <Square className="size-3" aria-hidden />
                                    </ui.Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {list.processes.length >= 80 ? (
                        <p className="text-muted-foreground">
                            {t("machine.processes.most", { count: list.processes.length })}
                        </p>
                    ) : null}
                    {list.runs?.length ? (
                        <>
                            <h4 className="font-semibold">{t("machine.processes.runs")}</h4>
                            <ul className="max-h-48 overflow-y-auto overscroll-contain">
                                {list.runs.map((entry) => (
                                    <li key={entry.id} className="flex min-w-0 items-center gap-2 py-0.5">
                                        <span className="min-w-0 flex-1 truncate font-mono">
                                            {entry.command}
                                        </span>
                                        <span
                                            className={ui.cn(
                                                "shrink-0 tabular-nums text-muted-foreground",
                                                entry.exitCode && "text-danger"
                                            )}
                                        >
                                            {entry.exitCode === null
                                                ? t("machine.processes.noExit")
                                                : t("machine.processes.exit", { code: entry.exitCode })}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </>
                    ) : null}
                </>
            )}
            <ui.ConfirmDeleteDialog
                open={asking !== null}
                onOpenChange={(next) => !next && setAsking(null)}
                name={asking?.command ?? ""}
                requireTyping={false}
                kind={t("machine.processes.kind")}
                title={t("machine.processes.stopTitle")}
                question={t("machine.processes.stopQuestion")}
                confirmLabel={t("machine.processes.confirm")}
                pendingLabel={t("machine.processes.stopping")}
                description={t("machine.processes.stopHint")}
                pending={busy === "stopProcess"}
                onConfirm={() => {
                    if (!asking) return;
                    void run({
                        action: "stopProcess",
                        sessionId,
                        pid: asking.pid,
                        started: asking.started
                    }).then(() => setAsking(null));
                }}
            />
        </div>
    );
}
