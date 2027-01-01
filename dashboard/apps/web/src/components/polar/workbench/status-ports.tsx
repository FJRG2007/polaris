"use client";

/**
 * The web servers the task on screen is running, read when the list is opened
 * and not before: nothing here asks on a timer.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { Globe, Network, Square } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { askPreviewPort } from "@/lib/polar/preview-port";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import * as checkout from "@/components/agents/sessions/checkout-client";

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
    const [confirm, dialog] = useConfirm();
    const [failed, setFailed] = useState(false);
    const [turn, setTurn] = useState(0);
    const stop = async (port: number) => {
        setOpen(false);
        const yes = await confirm({
            title: t("bench.statusBar.stopTitle", { port }),
            description: t("bench.statusBar.stopWhy"),
            confirmLabel: t("bench.statusBar.stop"),
            danger: true
        });
        if (!yes) return;
        const answer = await checkout.stopPort(sessionId, port).catch(() => null);
        setFailed(!answer?.ok);
        // Opened again to show what is left, or to say it did not stop.
        setTurn((now) => now + 1);
        setOpen(true);
    };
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
    }, [open, sessionId, turn]);
    return (
        <>
        {dialog}
        <ui.Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setFailed(false);
            }}
        >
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
                {failed ? (
                    <p role="alert" className="p-2 text-xs text-danger-ink">
                        {t("bench.statusBar.stopFailed")}
                    </p>
                ) : null}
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
                        <div key={port} className="flex items-center gap-1">
                            <button
                                type="button"
                                onClick={() => {
                                    setOpen(false);
                                    askPreviewPort(sessionId, port, "");
                                    onPreview();
                                }}
                                className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-start text-[0.8125rem] hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
                            >
                                <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                                <span className="font-mono tabular-nums">{port}</span>
                            </button>
                            <button
                                type="button"
                                aria-label={t("bench.statusBar.stopTitle", { port })}
                                onClick={() => void stop(port)}
                                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11"
                            >
                                <Square className="size-3.5" aria-hidden />
                            </button>
                        </div>
                    ))
                )}
            </ui.PopoverContent>
        </ui.Popover>
        </>
    );
}
