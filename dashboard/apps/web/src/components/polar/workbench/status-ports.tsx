"use client";

/**
 * The web servers the task on screen is running, read when the list is opened
 * and not before: nothing here asks on a timer.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { Globe, Network } from "lucide-react";
import { askPreviewPort } from "@/lib/polar/preview-port";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";

type Read = { state: "reading" } | { state: "failed" } | { state: "read"; open: readonly number[] };

export function StatusPorts({
    sessionId,
    onPreview
}: {
    sessionId: string;
    onPreview: () => void;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [read, setRead] = useState<Read>({ state: "reading" });
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setRead({ state: "reading" });
        polls
            .sessionPreview(sessionId, controller.signal)
            .then((result) => {
                const answer = result?.answer;
                if (!answer) setRead({ state: "failed" });
                else setRead({ state: "read", open: answer.kind === "ports" ? answer.open : [] });
            })
            .catch(() => {
                if (!controller.signal.aborted) setRead({ state: "failed" });
            });
        return () => controller.abort();
    }, [open, sessionId]);
    return (
        <ui.Popover open={open} onOpenChange={setOpen}>
            <ui.PopoverTrigger asChild>
                <button
                    type="button"
                    className="flex h-6 shrink-0 items-center gap-1 rounded px-1 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    <Network className="size-3" aria-hidden />
                    {t("bench.statusBar.ports")}
                </button>
            </ui.PopoverTrigger>
            <ui.PopoverContent side="top" align="start" className="w-56 p-1">
                {read.state === "reading" ? (
                    <ui.Skeleton className="m-1 h-6" />
                ) : read.state === "failed" ? (
                    <p role="alert" className="p-2 text-xs text-muted-foreground">
                        {t("code.unreachable")}
                    </p>
                ) : read.open.length === 0 ? (
                    <p className="p-2 text-xs text-muted-foreground">{t("bench.statusBar.noPorts")}</p>
                ) : (
                    read.open.map((port) => (
                        <button
                            key={port}
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                askPreviewPort(sessionId, port, "");
                                onPreview();
                            }}
                            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[0.8125rem] hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
                        >
                            <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="font-mono tabular-nums">{port}</span>
                        </button>
                    ))
                )}
            </ui.PopoverContent>
        </ui.Popover>
    );
}
