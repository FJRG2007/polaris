"use client";

/** The person's computers and servers and whether each one answers, read when
 *  the list is opened and not before. */

import * as ui from "@polaris/ui";
import { readPoll } from "@/lib/poll-fetch";
import { useEffect, useState } from "react";
import { Cable, Monitor, Server } from "lucide-react";
import type { PolarCodeComputer } from "@/lib/polar/code";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Read = readonly PolarCodeComputer[] | "reading" | "failed";

export function StatusConnections() {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [read, setRead] = useState<Read>("reading");
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        readPoll<PolarCodeComputer[]>("/api/polar/code/computers", {}, controller.signal)
            .then((list) => setRead(list))
            .catch(() => {
                if (!controller.signal.aborted) setRead("failed");
            });
        return () => controller.abort();
    }, [open]);
    return (
        <ui.Popover open={open} onOpenChange={setOpen}>
            <ui.PopoverTrigger asChild>
                <button
                    type="button"
                    className="flex h-6 shrink-0 items-center gap-1 rounded px-1 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    <Cable className="size-3" aria-hidden />
                    {t("bench.statusBar.connections")}
                </button>
            </ui.PopoverTrigger>
            <ui.PopoverContent
                side="top"
                align="start"
                className="max-h-72 w-60 overflow-y-auto overscroll-contain p-1"
            >
                {read === "reading" ? (
                    <ui.Skeleton className="m-1 h-6" />
                ) : read === "failed" ? (
                    <p role="alert" className="p-2 text-xs text-muted-foreground">
                        {t("code.unreachable")}
                    </p>
                ) : read.length === 0 ? (
                    <p className="p-2 text-xs text-muted-foreground">
                        {t("bench.statusBar.noConnections")}
                    </p>
                ) : (
                    <ul>
                        {read.map((each) => {
                            const Icon = each.kind === "server" ? Server : Monitor;
                            return (
                                <li
                                    key={each.id}
                                    className="flex h-8 items-center gap-2 px-2 text-[0.8125rem]"
                                >
                                    <Icon
                                        className="size-4 shrink-0 text-muted-foreground"
                                        aria-hidden
                                    />
                                    <span className="min-w-0 flex-1 truncate" title={each.name}>
                                        {each.name}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                                        <span
                                            aria-hidden
                                            className={ui.cn(
                                                "size-2 rounded-full",
                                                each.online && !each.off
                                                    ? "bg-success"
                                                    : "bg-muted-foreground/40"
                                            )}
                                        />
                                        {t(
                                            each.online && !each.off
                                                ? "bench.statusBar.online"
                                                : "bench.statusBar.offline"
                                        )}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </ui.PopoverContent>
        </ui.Popover>
    );
}
