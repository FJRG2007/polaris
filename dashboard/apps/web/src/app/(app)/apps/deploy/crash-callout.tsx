"use client";

/**
 * A service or database that keeps going down: why, how many times, what it printed, and
 * the one thing to do about that reason. Nothing at all while it is fine.
 */

import { Button } from "@polaris/ui";
import * as polls from "./deploy-polls";
import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { relativeTime } from "@/lib/relative-time";
import type { CrashView } from "@/lib/service-crashes/service";
import { pollWhileVisible } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

const LOOK_EVERY_MS = 30_000;

export function CrashCallout({
    kind,
    id,
    onMemory
}: {
    kind: "application" | "database";
    id: string;
    /** Opens where its memory limit is set, for somebody who may change it. */
    onMemory?: () => void;
}) {
    const t = useTranslations("deployService");
    const format = useDisplayFormat();
    const [crash, setCrash] = useState<CrashView | null>(null);

    useEffect(() => {
        const stop = new AbortController();
        const look = () => {
            void polls
                .crash(kind, id, stop.signal)
                // A read that failed says nothing about the service.
                .catch(() => undefined)
                .then((found) => {
                    if (found !== undefined && !stop.signal.aborted) setCrash(found);
                });
        };
        setCrash(null);
        look();
        const settle = pollWhileVisible(look, LOOK_EVERY_MS);
        return () => {
            stop.abort();
            settle();
        };
    }, [kind, id]);

    if (!crash) return null;
    const memory = crash.reason === "memory" && onMemory;
    return (
        <div
            role={crash.state === "restarted" ? "status" : "alert"}
            className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-danger-edge bg-danger-soft p-3"
        >
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger-ink" />
            <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium text-foreground">
                    {t(`crash.${crash.state}`, { count: crash.restarts })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                    {t(`crash.reasons.${crash.reason}`, { code: crash.exitCode ?? 0 })}{" "}
                    {t("crash.last", { when: relativeTime(crash.lastAt, format) })}
                </p>
                {crash.line && (
                    <p className="mt-1.5 break-words font-mono text-xs text-foreground">
                        {crash.line}
                    </p>
                )}
            </div>
            {memory && (
                <Button size="sm" variant="outline" className="ms-auto" onClick={onMemory}>
                    {t("crash.memoryLimit")}
                </Button>
            )}
        </div>
    );
}
