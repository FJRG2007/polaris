"use client";

/**
 * The conversations a coding CLI kept on a session's machine, made in its
 * terminal or by an earlier run: searched, read, and carried on here. Read when
 * the dialog is open and never on a timer.
 */

import * as ui from "@polaris/ui";
import { copyText } from "@/lib/context-menu/editing";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Copy, Play, Search } from "lucide-react";
import type { CliHistoryAnswer } from "@/lib/polar/code-cli-history";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

const ROUTE = "/api/polar/code/cli-history";

type List = Extract<CliHistoryAnswer, { kind: "list" }>;
type Read = Extract<CliHistoryAnswer, { kind: "read" }>;

export function CliHistoryDialog({
    sessionId,
    open,
    onOpenChange
}: {
    sessionId: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("polar");
    const format = useDisplayFormat();
    const [typed, setTyped] = useState("");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(0);
    const [list, setList] = useState<List | null>(null);
    const [reading, setReading] = useState<List["rows"][number] | null>(null);
    const [read, setRead] = useState<Read | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!open) return;
        setTyped("");
        setSearch("");
        setPage(0);
        setReading(null);
        setProblem(null);
    }, [open]);

    const ask = useCallback(
        async (query: Record<string, string>, signal: AbortSignal) => {
            const answer = await readPoll<CliHistoryAnswer>(ROUTE, { sessionId, ...query }, signal).catch(
                (): CliHistoryAnswer => ({ error: t("code.cliHistory.errors.unreadable") })
            );
            if (signal.aborted) return null;
            if ("error" in answer) {
                setProblem(answer.error);
                return null;
            }
            return answer;
        },
        [sessionId, t]
    );

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setList(null);
        setProblem(null);
        void ask({ q: search, page: String(page) }, controller.signal).then((answer) => {
            if (answer?.kind === "list") setList(answer);
        });
        return () => controller.abort();
    }, [open, search, page, ask]);

    const [from, setFrom] = useState(0);
    const readingId = reading?.id ?? null;
    useEffect(() => {
        if (!open || !readingId) return;
        const controller = new AbortController();
        setProblem(null);
        void ask({ id: readingId, from: String(from) }, controller.signal).then((answer) => {
            if (answer?.kind !== "read") return;
            setRead((before) =>
                from > 0 && before ? { ...answer, messages: [...before.messages, ...answer.messages] } : answer
            );
        });
        return () => controller.abort();
    }, [open, readingId, from, ask]);

    const show = (row: List["rows"][number] | null) => {
        setRead(null);
        setFrom(0);
        setCopied(false);
        setProblem(null);
        setReading(row);
    };

    const carryOn = async (id: string) => {
        if (busy) return;
        setBusy(true);
        setProblem(null);
        const answer = await sendAction<{ error?: string }>(ROUTE, { sessionId, id }).catch(() => ({
            error: t("code.cliHistory.errors.failed")
        }));
        setBusy(false);
        if (answer.error) setProblem(answer.error);
        else onOpenChange(false);
    };

    const skeleton = (
        <div className="space-y-2" aria-busy>
            {[80, 55, 70].map((width) => (
                <ui.Skeleton key={width} className="h-10" style={{ width: `${width}%` }} />
            ))}
        </div>
    );

    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent className="max-w-2xl">
                <ui.DialogHeader>
                    <ui.DialogTitle className="min-w-0 truncate pe-8">
                        {reading ? reading.title || reading.id : t("code.cliHistory.title")}
                    </ui.DialogTitle>
                </ui.DialogHeader>
                {reading ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <ui.Button variant="ghost" size="sm" onClick={() => show(null)}>
                            <ArrowLeft className="size-4 rtl:rotate-180" />
                            {t("code.cliHistory.back")}
                        </ui.Button>
                        <span className="min-w-0 flex-1" />
                        <ui.Button
                            variant="outline"
                            size="sm"
                            onClick={() => void copyText(reading.command).then(setCopied)}
                        >
                            <Copy className="size-4" />
                            {t(copied ? "code.cliHistory.copied" : "code.cliHistory.copy")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            disabled={busy || reading.id === list?.current}
                            onClick={() => void carryOn(reading.id)}
                        >
                            <Play className="size-4" />
                            {t("code.cliHistory.continue")}
                        </ui.Button>
                    </div>
                ) : (
                    <form
                        className="flex gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            setPage(0);
                            setSearch(typed.trim());
                        }}
                    >
                        <ui.Input
                            value={typed}
                            maxLength={200}
                            className="min-w-0 flex-1"
                            placeholder={t("code.cliHistory.search")}
                            aria-label={t("code.cliHistory.search")}
                            onChange={(event) => setTyped(event.target.value)}
                        />
                        <ui.Button type="submit" variant="outline" aria-label={t("code.cliHistory.find")}>
                            <Search className="size-4" />
                        </ui.Button>
                    </form>
                )}
                {problem ? (
                    <p role="alert" className="text-sm text-danger-ink">
                        {problem}
                    </p>
                ) : null}
                <div className="max-h-[55vh] min-h-32 overflow-y-auto overscroll-contain">
                    {reading ? (
                        !read ? (
                            problem ? null : (
                                skeleton
                            )
                        ) : (
                            <div className="space-y-3">
                                {read.messages.map((message, index) => (
                                    <div key={index} className="space-y-0.5">
                                        <p className="text-xs font-medium text-muted-foreground">
                                            {t(`code.cliHistory.${message.role}`)}
                                        </p>
                                        <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
                                    </div>
                                ))}
                                {read.more ? (
                                    <ui.Button variant="ghost" size="sm" onClick={() => setFrom(read.next)}>
                                        {t("code.cliHistory.more")}
                                    </ui.Button>
                                ) : null}
                            </div>
                        )
                    ) : !list ? (
                        problem ? null : (
                            skeleton
                        )
                    ) : list.rows.length === 0 ? (
                        <p className="py-6 text-center text-sm text-muted-foreground">
                            {t(search || page > 0 ? "code.cliHistory.noMatch" : "code.cliHistory.empty")}
                        </p>
                    ) : (
                        <ul className="space-y-1">
                            {list.rows.map((row) => (
                                <li key={row.id}>
                                    <ui.Button
                                        variant="ghost"
                                        className="h-auto w-full flex-col items-start gap-0.5 py-2 text-start [@media(pointer:coarse)]:min-h-11"
                                        onClick={() => show(row)}
                                    >
                                        <span className="w-full truncate">{row.title || row.id}</span>
                                        <span className="w-full truncate text-xs font-normal text-muted-foreground">
                                            {[
                                                row.id === list.current ? t("code.cliHistory.current") : "",
                                                format.dateTime(row.at),
                                                row.folder
                                            ]
                                                .filter(Boolean)
                                                .join(" - ")}
                                        </span>
                                    </ui.Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {!reading && (page > 0 || list?.more) ? (
                    <div className="flex justify-between gap-2">
                        <ui.Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                            {t("code.cliHistory.newer")}
                        </ui.Button>
                        <ui.Button variant="ghost" size="sm" disabled={!list?.more} onClick={() => setPage(page + 1)}>
                            {t("code.cliHistory.older")}
                        </ui.Button>
                    </div>
                ) : null}
            </ui.DialogContent>
        </ui.Dialog>
    );
}
