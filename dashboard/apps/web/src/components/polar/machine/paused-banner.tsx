"use client";

/**
 * Says a session's machine is paused, above its workspace, with the button
 * that resumes it. A message, a terminal or a preview resumes it too.
 */

import * as ui from "@polaris/ui";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MACHINE_PATH, useMachineAction } from "./machine-section";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

const LOOK_MS = 10_000;

export function PausedBanner({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [paused, setPaused] = useState(false);
    const read = useCallback(async () => {
        try {
            const answer = await readLifecycle<{ paused?: boolean }>(MACHINE_PATH, { sessionId, only: "paused" });
            setPaused(answer.paused === true);
        } catch {
            // Said nothing rather than guessed; the next look asks again.
        }
    }, [sessionId]);
    const { busy, run } = useMachineAction(read);
    useEffect(() => {
        setPaused(false);
        void read();
        return ui.pollWhileVisible(() => void read(), LOOK_MS);
    }, [read]);
    if (!paused) return null;
    return (
        <div role="status" className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-muted px-3 py-2">
            <Pause className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <p className="min-w-0 flex-1 text-sm">{t("machine.banner")}</p>
            <ui.Button
                size="sm"
                className="[@media(pointer:coarse)]:h-11"
                disabled={Boolean(busy)}
                onClick={() => void run({ action: "resume", sessionId })}
            >
                <Play className="size-4" aria-hidden />
                {t("machine.resume")}
            </ui.Button>
        </div>
    );
}
