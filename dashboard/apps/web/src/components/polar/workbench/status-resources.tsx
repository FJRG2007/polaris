"use client";

/** What the session's machine is using, read only while this is on screen and
 *  the browser tab is visible. */

import * as core from "@polaris/core";
import { Cpu } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useMachine } from "@/components/polar/machine/machine-section";

export function StatusResources({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const { answer } = useMachine(sessionId);
    const machine = answer?.kind === "machine" ? answer.machine : null;
    // Nothing to say for one that is not running or cannot be measured.
    if (!machine || machine.cpuPercent === null || machine.memoryBytes === null) return null;
    return (
        <span
            className="flex h-6 shrink-0 items-center gap-1 tabular-nums"
            aria-label={t("bench.statusBar.machine")}
        >
            <Cpu className="size-3" aria-hidden />
            {t("bench.statusBar.usedBy", {
                cpu: Math.round(machine.cpuPercent),
                memory: core.formatBytes(machine.memoryBytes)
            })}
        </span>
    );
}
