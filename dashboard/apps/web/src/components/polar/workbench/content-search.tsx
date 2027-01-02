"use client";

/** Finding text in every file of a session's checkout, new files included. */

import * as ui from "@polaris/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FoundFile } from "@/lib/agents/checkout-search";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as checkout from "@/components/agents/sessions/checkout-client";
import { CaseSensitive, ChevronRight, FileCode2, Regex, Search, WholeWord } from "lucide-react";

/** Typing settles before the files are searched. */
const WAIT_MS = 250;
/** Matches drawn at once; past it the list says so. */
const DRAWN = 500;

interface Found {
    readonly files: readonly FoundFile[];
    readonly cut: boolean;
}

export function ContentSearch({
    sessionId,
    live,
    onOpen
}: {
    sessionId: string;
    live: boolean;
    onOpen: (path: string, line: number, keep: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState("");
    const [where, setWhere] = useState("");
    const [how, setHow] = useState({ matchCase: false, word: false, regexp: false });
    const [found, setFound] = useState<Found | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [searching, setSearching] = useState(false);
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => field.current?.focus(), []);

    useEffect(() => {
        setProblem(null);
        if (!text || !live) {
            setFound(null);
            setSearching(false);
            return;
        }
        const controller = new AbortController();
        setSearching(true);
        const timer = window.setTimeout(() => {
            checkout
                .searchFiles(sessionId, { text, where, ...how }, controller.signal)
                .then((answer) => {
                    if (controller.signal.aborted) return;
                    setSearching(false);
                    if (answer.ok) setFound(answer);
                    else {
                        setFound(null);
                        setProblem(t(`bench.problem.${answer.problem}`));
                    }
                })
                .catch(() => {
                    if (controller.signal.aborted) return;
                    setSearching(false);
                    setProblem(t("bench.problem.offline"));
                });
        }, WAIT_MS);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [sessionId, live, text, where, how, t]);

    const count = useMemo(
        () => found?.files.reduce((sum, file) => sum + file.lines.length, 0) ?? 0,
        [found]
    );
    if (!live)
        return (
            <p className="p-4 text-[0.8125rem] text-muted-foreground">{t("bench.problem.over")}</p>
        );

    const option = (key: keyof typeof how, label: string, Icon: typeof Regex) => (
        <button
            type="button"
            aria-pressed={how[key]}
            aria-label={label}
            title={label}
            onClick={() => setHow({ ...how, [key]: !how[key] })}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-pressed:bg-primary/25 aria-pressed:text-foreground [@media(pointer:coarse)]:size-9"
        >
            <Icon className="size-3.5" />
        </button>
    );
    let drawn = 0;
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 space-y-1.5 p-2">
                <div className="flex h-7 items-center gap-1 rounded-md border border-border bg-field ps-2 pe-1 focus-within:ring-1 focus-within:ring-ring [@media(pointer:coarse)]:h-11">
                    <input
                        ref={field}
                        value={text}
                        maxLength={500}
                        spellCheck={false}
                        aria-label={t("bench.find.text")}
                        placeholder={t("bench.find.text")}
                        onChange={(event) => setText(event.target.value)}
                        className="min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-muted-foreground"
                    />
                    {option("matchCase", t("bench.editor.matchCase"), CaseSensitive)}
                    {option("word", t("bench.editor.byWord"), WholeWord)}
                    {option("regexp", t("bench.editor.regexp"), Regex)}
                </div>
                <ui.Input
                    value={where}
                    maxLength={500}
                    spellCheck={false}
                    aria-label={t("bench.find.where")}
                    placeholder={t("bench.find.where")}
                    onChange={(event) => setWhere(event.target.value)}
                    className="h-7 text-[0.8125rem] [@media(pointer:coarse)]:h-11"
                />
            </div>
            <p
                role="status"
                className="min-h-5 shrink-0 px-3 pb-1 text-[0.6875rem] text-muted-foreground"
            >
                {searching
                    ? t("bench.find.searching")
                    : found && count > 0
                      ? t(found.cut ? "bench.find.first" : "bench.find.count", {
                            count,
                            files: found.files.length
                        })
                      : null}
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3">
                {problem ? (
                    <p role="alert" className="px-2 text-[0.8125rem] text-danger-ink">
                        {problem}
                    </p>
                ) : !text ? (
                    <ui.EmptyState
                        icon={<Search className="size-5" />}
                        title={t("bench.find.start")}
                    />
                ) : found && count === 0 && !searching ? (
                    <p className="px-2 text-[0.8125rem] text-muted-foreground">
                        {t("bench.find.none")}
                    </p>
                ) : null}
                {found?.files.map((file) => {
                    if (drawn >= DRAWN) return null;
                    const open = !folded.has(file.path);
                    const cut = file.path.lastIndexOf("/");
                    const lines = open ? file.lines.slice(0, DRAWN - drawn) : [];
                    drawn += lines.length;
                    return (
                        <div key={file.path}>
                            <button
                                type="button"
                                aria-expanded={open}
                                title={file.path}
                                onClick={() =>
                                    setFolded((now) => {
                                        const next = new Set(now);
                                        if (!next.delete(file.path)) next.add(file.path);
                                        return next;
                                    })
                                }
                                className="flex h-7 w-full min-w-0 items-center gap-1 rounded-md px-1 text-start text-[0.8125rem] outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                                <ChevronRight
                                    className={ui.cn(
                                        "size-3.5 shrink-0 text-muted-foreground transition-transform",
                                        open && "rotate-90"
                                    )}
                                />
                                <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="max-w-[70%] shrink-0 truncate">
                                    {file.path.slice(cut + 1)}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[0.6875rem] text-muted-foreground">
                                    {file.path.slice(0, Math.max(0, cut))}
                                </span>
                                <span className="shrink-0 rounded-full bg-foreground/10 px-1.5 text-[0.6875rem] tabular-nums text-muted-foreground">
                                    {file.lines.length}
                                </span>
                            </button>
                            {lines.map(({ line, before, match, after }) => (
                                <button
                                    key={line}
                                    type="button"
                                    title={`${before}${match}${after}`.trim()}
                                    onClick={() => onOpen(file.path, line, false)}
                                    onDoubleClick={() => onOpen(file.path, line, true)}
                                    className="flex h-5 w-full min-w-0 items-center gap-2 rounded pe-2 ps-6 text-start font-mono text-[0.6875rem] outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring [@media(pointer:coarse)]:h-9"
                                >
                                    <span className="w-8 shrink-0 text-end tabular-nums text-muted-foreground">
                                        {line}
                                    </span>
                                    <span className="min-w-0 truncate" dir="ltr">
                                        {before.trimStart().slice(-60)}
                                        <mark className="rounded-sm bg-warning/30 text-foreground">
                                            {match}
                                        </mark>
                                        {after}
                                    </span>
                                </button>
                            ))}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
