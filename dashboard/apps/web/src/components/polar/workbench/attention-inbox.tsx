"use client";

/**
 * The status bar's one place for what needs the person: open a session that
 * asks or finished, or mark every finished one read, with a way back.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { CircleDot, MessageCircleQuestion } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AttentionItem } from "@/lib/polar/workbench/attention";

export function AttentionInbox({
    items,
    onOpen,
    onMark
}: {
    items: readonly AttentionItem[];
    onOpen: (id: string, title: string) => void;
    /** Marks finished sessions read, or unread again on undo. */
    onMark: (ids: readonly string[], unread: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [cleared, setCleared] = useState<readonly string[]>([]);
    const asking = items.filter((item) => item.why === "asking").length;
    const finished = items.filter((item) => item.why === "unread").map((item) => item.id);
    if (items.length === 0 && cleared.length === 0) return null;
    const label =
        asking > 0
            ? t("bench.asking", { count: asking })
            : t("bench.inbox.unread", { count: finished.length });
    return (
        <ui.Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setCleared([]);
            }}
        >
            <ui.PopoverTrigger asChild>
                <button
                    type="button"
                    className={ui.cn(
                        "flex h-6 shrink-0 items-center gap-1 rounded px-1 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        asking > 0 && "text-warning"
                    )}
                >
                    {asking > 0 ? (
                        <MessageCircleQuestion className="size-3" aria-hidden />
                    ) : (
                        <CircleDot className="size-3" aria-hidden />
                    )}
                    {label}
                </button>
            </ui.PopoverTrigger>
            <ui.PopoverContent
                align="end"
                side="top"
                className="flex max-h-[min(24rem,60dvh)] w-80 max-w-[calc(100vw-1rem)] flex-col gap-1 p-2"
            >
                <p className="px-1 text-xs font-medium">{t("bench.inbox.title")}</p>
                {items.length === 0 ? (
                    <p className="px-1 text-xs text-muted-foreground">{t("bench.inbox.none")}</p>
                ) : null}
                <ul className="min-h-0 overflow-y-auto overscroll-contain">
                    {items.map((item) => (
                        <li key={item.id}>
                            <button
                                type="button"
                                className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded px-1 text-start text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                                onClick={() => {
                                    setOpen(false);
                                    onOpen(item.id, item.title);
                                }}
                            >
                                {item.why === "asking" ? (
                                    <MessageCircleQuestion
                                        className="size-3.5 shrink-0 text-warning-ink"
                                        aria-hidden
                                    />
                                ) : (
                                    <CircleDot className="size-3.5 shrink-0 text-primary" aria-hidden />
                                )}
                                <span className="min-w-0 flex-1 truncate" title={item.title}>
                                    {item.title}
                                </span>
                                <span className="shrink-0 text-muted-foreground">
                                    {t(`bench.inbox.${item.why === "asking" ? "asks" : "done"}`)}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
                {finished.length > 0 ? (
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            setCleared(finished);
                            onMark(finished, false);
                        }}
                    >
                        {t("bench.inbox.clear")}
                    </ui.Button>
                ) : cleared.length > 0 ? (
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            onMark(cleared, true);
                            setCleared([]);
                        }}
                    >
                        {t("bench.inbox.undo")}
                    </ui.Button>
                ) : null}
            </ui.PopoverContent>
        </ui.Popover>
    );
}
