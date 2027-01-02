"use client";

/**
 * What the packages downloaded in a session's machine take, in its details, and
 * dropping them. Measured when opened, never on a timer: adding up folders is
 * work for the machine.
 */

import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { useCallback, useState } from "react";
import type { MachineCaches } from "@/lib/agents/machine/caches";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MACHINE_PATH, useMachineAction } from "./machine-section";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

export function MachineCacheList({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [found, setFound] = useState<MachineCaches | null>(null);
    const [error, setError] = useState("");
    const read = useCallback(async () => {
        setError("");
        try {
            const next = await readLifecycle<MachineCaches | { error: string }>(MACHINE_PATH, {
                sessionId,
                only: "caches"
            });
            if ("error" in next) setError(next.error);
            else setFound(next);
        } catch {
            setError(t("machine.errors.unreadable"));
        }
    }, [sessionId, t]);
    const { busy, run } = useMachineAction(read);
    const total = (found?.caches ?? []).reduce((sum, cache) => sum + cache.bytes, 0);

    return (
        <div className="flex min-w-0 flex-col gap-1.5 text-xs">
            <ui.Button
                variant="ghost"
                size="sm"
                className="self-start [@media(pointer:coarse)]:h-11"
                aria-expanded={open}
                onClick={() => {
                    if (!open) void read();
                    setOpen(!open);
                }}
            >
                {t("machine.caches.open")}
            </ui.Button>
            {!open ? null : error ? (
                <p className="text-danger">{error}</p>
            ) : !found ? (
                <ui.Skeleton className="h-16 w-full" />
            ) : total === 0 ? (
                <p className="text-muted-foreground">{t("machine.caches.none")}</p>
            ) : (
                <>
                    <ul>
                        {found.caches.map((cache) => (
                            <li key={cache.tool} className="flex min-w-0 items-center gap-2 py-0.5">
                                <span className="min-w-0 flex-1 truncate font-mono">
                                    {cache.tool}
                                </span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {core.formatBytes(cache.bytes)}
                                </span>
                            </li>
                        ))}
                    </ul>
                    <p className="text-muted-foreground">{t("machine.caches.hint")}</p>
                    <ui.Button
                        variant="outline"
                        size="sm"
                        className="self-start [@media(pointer:coarse)]:h-11"
                        disabled={Boolean(busy)}
                        onClick={() =>
                            void run(
                                { action: "clearCaches", sessionId },
                                t("machine.caches.cleared", { size: core.formatBytes(total) })
                            )
                        }
                    >
                        {busy
                            ? t("machine.caches.clearing")
                            : t("machine.caches.clear", { size: core.formatBytes(total) })}
                    </ui.Button>
                </>
            )}
        </div>
    );
}
