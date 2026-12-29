"use client";

/** How one monitor stands, as a dot and as a line of text. */

import { cn } from "@polaris/ui";
import type { CheckView } from "../lib/manage";
import type { StatusTranslator } from "../lib/i18n";

export type MonitorState = "up" | "down" | "paused" | "waiting";

export function monitorState(check: CheckView): MonitorState {
    if (!check.enabled) return "paused";
    if (check.lastStatus === "up") return "up";
    return check.lastStatus === "down" ? "down" : "waiting";
}

const TONE: Record<MonitorState, string> = {
    up: "bg-success",
    down: "bg-danger",
    paused: "bg-muted-foreground/30",
    waiting: "bg-muted-foreground/40"
};

export function MonitorDot({ check }: { check: CheckView }) {
    return (
        <span
            className={cn("size-2 shrink-0 rounded-full", TONE[monitorState(check)])}
            aria-hidden
        />
    );
}

/** A failure's code in words. */
export function errorWords(error: string | null, t: StatusTranslator): string {
    return t(`checkError.${(error ?? "network") as "network"}`);
}

export function monitorLine(check: CheckView, t: StatusTranslator, locale: string): string {
    if (!check.enabled) return t("check.paused");
    if (!check.lastCheckedAt) return t("check.waiting");
    const at = new Date(check.lastCheckedAt).toLocaleTimeString(locale, { timeStyle: "short" });
    if (check.lastStatus !== "up") {
        return t("check.lastDown", { at, reason: errorWords(check.lastError, t) });
    }
    return check.lastLatencyMs === null
        ? `${t("detail.up")} - ${at}`
        : t("check.lastUp", { at, ms: check.lastLatencyMs.toString() });
}
