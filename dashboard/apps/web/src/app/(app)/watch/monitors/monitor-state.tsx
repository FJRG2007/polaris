"use client";

/** How one monitor stands: a dot, a line of text and its heartbeat bar. */

import { cn } from "@polaris/ui";
import type { Beat, MonitorView } from "@/lib/monitors/views";
import { useTranslations } from "@/components/i18n/i18n-provider";

export type MonitorState = "up" | "down" | "paused" | "waiting";

export function monitorState(monitor: MonitorView): MonitorState {
    if (!monitor.enabled) return "paused";
    if (monitor.lastStatus === "up") return "up";
    return monitor.lastStatus === "down" ? "down" : "waiting";
}

const TONE: Record<MonitorState, string> = {
    up: "bg-success",
    down: "bg-danger",
    paused: "bg-muted-foreground/30",
    waiting: "bg-muted-foreground/40"
};

export function MonitorDot({ monitor }: { monitor: MonitorView }) {
    const t = useTranslations("watch");
    const state = monitorState(monitor);
    return (
        <span
            className={cn("size-2 shrink-0 rounded-full", TONE[state])}
            role="img"
            aria-label={t(`monitors.state.${state}`)}
        />
    );
}

/** What the monitor is called: its name, else what it watches. */
export function monitorTitle(monitor: MonitorView): string {
    if (monitor.name) return monitor.name;
    return `${monitor.target}${monitor.port ? `:${monitor.port}` : ""}`;
}

export function HeartbeatBar({ beats }: { beats: readonly Beat[] }) {
    const t = useTranslations("watch");
    const up = beats.filter((beat) => beat.ok).length;
    return (
        <span
            className="flex h-5 shrink-0 items-stretch gap-px"
            role="img"
            aria-label={t("monitors.list.beats", {
                up: up.toString(),
                total: beats.length.toString()
            })}
        >
            {beats.map((beat) => (
                <span
                    key={beat.at}
                    className={cn("w-1 rounded-sm", beat.ok ? "bg-success" : "bg-danger")}
                />
            ))}
        </span>
    );
}
