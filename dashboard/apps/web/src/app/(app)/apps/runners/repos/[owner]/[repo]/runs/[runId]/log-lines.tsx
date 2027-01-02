"use client";

/**
 * The rows of a job's log, drawn only where they are on screen. It follows the
 * end while the job runs, until the reader scrolls away from it.
 */

import { useMemo, useState } from "react";
import { Button, CopyButton, Input, cn } from "@polaris/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useFollowBottom } from "@/lib/use-follow-bottom";
import { startDownload } from "@/lib/drive/downloads";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { parseLog, visibleRows, type LogRow } from "@/lib/runners/log-view";
import { ArrowDown, ChevronDown, ChevronRight, CircleAlert, Download, TriangleAlert } from "lucide-react";

const ROW = 20;

function saveText(text: string, name: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
}

export function LogLines({
    text,
    live,
    note,
    fileName,
    downloadHref
}: {
    text: string;
    live: boolean;
    note: string | null;
    fileName: string;
    /** GitHub's whole log, once there is one; before that, what is on screen. */
    downloadHref: string | null;
}) {
    const t = useTranslations("runners");
    const [query, setQuery] = useState("");
    const [times, setTimes] = useState(false);
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [away, setAway] = useState(false);
    const rows = useMemo(() => parseLog(text), [text]);
    const shown = useMemo(() => visibleRows(rows, folded, query), [rows, folded, query]);
    const follow = useFollowBottom<HTMLDivElement>(text, live && !query.trim());
    const virtual = useVirtualizer({
        count: shown.length,
        getScrollElement: () => follow.ref.current,
        estimateSize: () => ROW,
        overscan: 20,
        initialRect: { width: 800, height: 512 }
    });
    const drawn = virtual.getVirtualItems();

    const onScroll = () => {
        follow.onScroll();
        const element = follow.ref.current;
        if (element) setAway(element.scrollHeight - element.scrollTop - element.clientHeight > ROW * 2);
    };

    const toggle = (key: string) =>
        setFolded((held) => {
            const next = new Set(held);
            if (!next.delete(key)) next.add(key);
            return next;
        });

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    type="search"
                    className="w-56"
                    aria-label={t("view.log.search")}
                    placeholder={t("view.log.search")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {query.trim() ? (
                    <span className="text-xs text-muted-foreground">{t("view.log.matches", { count: shown.length })}</span>
                ) : null}
                <span className="ms-auto flex flex-wrap items-center gap-2">
                    <Button size="sm" variant={times ? "secondary" : "ghost"} aria-pressed={times} onClick={() => setTimes(!times)}>
                        {t("view.log.timestamps")}
                    </Button>
                    <CopyButton value={text} label={t("view.log.title")} />
                    {downloadHref ? (
                        <Button asChild size="sm" variant="ghost">
                            <a
                                href={downloadHref}
                                download
                                onClick={(event) => {
                                    event.preventDefault();
                                    startDownload(downloadHref, fileName);
                                }}
                            >
                                <Download className="size-4" /> {t("view.log.download")}
                            </a>
                        </Button>
                    ) : (
                        <Button size="sm" variant="ghost" onClick={() => saveText(text, fileName)}>
                            <Download className="size-4" /> {t("view.log.download")}
                        </Button>
                    )}
                </span>
            </div>
            {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
            <div className="relative min-w-0">
                <div
                    ref={follow.ref}
                    onScroll={onScroll}
                    tabIndex={0}
                    role="region"
                    aria-label={t("view.log.title")}
                    className="h-[32rem] max-h-[70vh] overflow-auto overscroll-contain rounded-lg border border-border bg-muted/30 px-3 font-mono text-xs"
                >
                    <div
                        className="w-max min-w-full"
                        style={{
                            paddingTop: drawn[0]?.start ?? 0,
                            paddingBottom: virtual.getTotalSize() - (drawn[drawn.length - 1]?.end ?? 0)
                        }}
                    >
                        {drawn.map(({ index }) => {
                            const row = shown[index] as LogRow;
                            return (
                                <Row
                                    key={row.n}
                                    row={row}
                                    time={times}
                                    open={row.key === null || !folded.has(row.key)}
                                    onToggle={toggle}
                                />
                            );
                        })}
                    </div>
                </div>
                {live && away ? (
                    <Button
                        size="sm"
                        variant="secondary"
                        className="absolute bottom-3 end-4"
                        onClick={() => {
                            follow.stick();
                            setAway(false);
                        }}
                    >
                        <ArrowDown className="size-4" /> {t("view.log.latest")}
                    </Button>
                ) : null}
            </div>
        </div>
    );
}

function Row({
    row,
    time,
    open,
    onToggle
}: {
    row: LogRow;
    time: boolean;
    open: boolean;
    onToggle: (key: string) => void;
}) {
    const t = useTranslations("runners");
    const level = row.kind === "error" || row.kind === "warning" ? row.kind : null;
    const Level = level === "error" ? CircleAlert : TriangleAlert;
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
        <div
            data-kind={row.kind}
            className={cn(
                "flex h-5 items-center gap-2 whitespace-pre",
                level === "error" && "bg-danger-soft font-medium text-danger-ink",
                level === "warning" && "text-warning",
                row.kind === "command" && "text-primary"
            )}
        >
            {time && row.time ? <span className="shrink-0 text-muted-foreground">{row.time.slice(11, 23)}</span> : null}
            {row.key !== null ? (
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => onToggle(row.key as string)}
                    className="flex items-center gap-1 font-medium hover:underline"
                >
                    <Chevron aria-hidden className="size-3.5" />
                    {row.text}
                </button>
            ) : (
                <>
                    {level ? (
                        <span className="flex shrink-0 items-center gap-1 uppercase">
                            <Level aria-hidden className="size-3.5" />
                            {t(`view.log.${level}`)}
                        </span>
                    ) : null}
                    <span className={cn(row.group !== null && "ps-4")}>{row.text}</span>
                </>
            )}
        </div>
    );
}
