"use client";

/** Going anywhere in the workbench by name: the files of the session on
 *  screen, every session and every chat. */

import * as ui from "@polaris/ui";
import { FileCode2, Globe, Search } from "lucide-react";
import { rankMatch } from "@/lib/polar/menu/rank";
import { isPlainAddress } from "@/lib/polar/browser-address";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** As many as a glance takes in; typing narrows it. */
const SHOWN = 50;

export interface PaletteTarget {
    readonly target: TabTarget;
    readonly title: string;
    readonly note?: string;
    readonly icon: ReactNode;
}

export interface PaletteAction {
    readonly action: string;
    readonly title: string;
    readonly icon: ReactNode;
    readonly run: () => void;
    /** Why it cannot run now. */
    readonly why?: string;
}

export type PaletteEntry = PaletteTarget | PaletteAction;

/** With nothing typed: this many of the latest, then everything that can be done. */
const RECENT = 8;

type Kind = "file" | "session" | "chat" | "action";
const kindOf = (entry: PaletteEntry): Kind =>
    "action" in entry
        ? "action"
        : entry.target.kind === "file"
          ? "file"
          : entry.target.kind === "chat"
            ? "chat"
            : "session";

export function WorkbenchPalette({
    open,
    onOpenChange,
    sessionId,
    entries,
    actions,
    onChoose,
    onBrowse
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Whose files are listed; null lists none. */
    sessionId: string | null;
    /** The sessions and chats, most recent first. */
    entries: readonly PaletteTarget[];
    actions: readonly PaletteAction[];
    onChoose: (entry: PaletteTarget, beside: boolean) => void;
    /** Opens an address in the browser of the task on screen. */
    onBrowse: (url: string) => void;
}) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const [at, setAt] = useState(0);
    const [files, setFiles] = useState<{ sessionId: string; paths: readonly string[] } | null>(
        null
    );
    const list = useRef<HTMLUListElement>(null);
    const browse = useRef(onBrowse);
    browse.current = onBrowse;
    const term = useDeferredValue(query.trim());

    useEffect(() => {
        if (!open) return;
        setQuery("");
        setAt(0);
        if (!sessionId) return;
        const controller = new AbortController();
        polls
            .sessionFiles(sessionId, controller.signal)
            .then((result) => {
                if (result?.answer?.kind === "files")
                    setFiles({ sessionId, paths: result.answer.paths });
            })
            // The sessions and chats are still there to go to.
            .catch(() => undefined);
        return () => controller.abort();
    }, [open, sessionId]);
    useEffect(() => setAt(0), [term]);
    useEffect(() => {
        list.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
    }, [at]);

    const hits = useMemo((): PaletteEntry[] => {
        if (!open) return [];
        if (!term) return [...entries.slice(0, RECENT), ...actions];
        const scored: { entry: PaletteEntry; score: number }[] = [];
        for (const entry of [...entries, ...actions]) {
            const match = rankMatch(term, entry.title);
            if (match) scored.push({ entry, score: match.score });
        }
        if (files && files.sessionId === sessionId)
            for (const path of files.paths) {
                const cut = path.lastIndexOf("/");
                const name = path.slice(cut + 1);
                // A name counts for more than the folders it is in.
                const score =
                    rankMatch(term, name)?.score ??
                    (path.toLowerCase().includes(term.toLowerCase()) ? 3.5 : null);
                if (score === null) continue;
                scored.push({
                    entry: {
                        target: { kind: "file", sessionId: files.sessionId, path },
                        title: name,
                        note: path.slice(0, Math.max(0, cut)),
                        icon: <FileCode2 />
                    },
                    score: score + Math.min(path.length, 400) / 1000
                });
            }
        const found = scored
            .sort((a, b) => a.score - b.score)
            .slice(0, SHOWN)
            .map(({ entry }) => entry);
        if (!sessionId || !isPlainAddress(term)) return found;
        const browsed: PaletteAction = {
            action: "browse",
            title: t("bench.palette.browse", { address: term }),
            icon: <Globe />,
            run: () => browse.current(term)
        };
        return [browsed, ...found];
    }, [open, entries, actions, files, sessionId, term, t]);

    const choose = (index: number, beside: boolean) => {
        const entry = hits[index];
        if (!entry || ("action" in entry && entry.why)) return;
        onOpenChange(false);
        if ("action" in entry) entry.run();
        else onChoose(entry, beside);
    };
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent
                showClose={false}
                aria-describedby={undefined}
                className="top-[12%] max-w-xl translate-y-0 gap-0 overflow-hidden p-0"
            >
                <ui.DialogTitle className="sr-only">{t("bench.palette.title")}</ui.DialogTitle>
                <div className="flex items-center gap-2 border-b border-border px-3">
                    <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <input
                        autoFocus
                        value={query}
                        spellCheck={false}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
                            if (step) {
                                event.preventDefault();
                                if (hits.length > 0)
                                    setAt((now) => (now + step + hits.length) % hits.length);
                            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                choose(at, event.ctrlKey || event.metaKey);
                            }
                        }}
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="bench-palette"
                        aria-activedescendant={hits.length > 0 ? `bench-palette-${at}` : undefined}
                        aria-label={t("bench.palette.title")}
                        placeholder={t(
                            sessionId ? "bench.palette.withFiles" : "bench.palette.search"
                        )}
                        className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    />
                </div>
                <ul
                    id="bench-palette"
                    ref={list}
                    role="listbox"
                    className="max-h-96 overflow-y-auto overscroll-contain p-1"
                >
                    {hits.map((entry, index) => (
                        <li
                            key={"action" in entry ? entry.action : JSON.stringify(entry.target)}
                            id={`bench-palette-${index}`}
                            data-index={index}
                            role="option"
                            aria-selected={index === at}
                            title={
                                "action" in entry
                                    ? entry.why
                                    : entry.target.kind === "file"
                                      ? entry.target.path
                                      : entry.title
                            }
                            aria-disabled={("action" in entry && !!entry.why) || undefined}
                            onMouseMove={() => setAt(index)}
                            onClick={(event) => choose(index, event.ctrlKey || event.metaKey)}
                            className={ui.cn(
                                "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[0.8125rem] [@media(pointer:coarse)]:h-11",
                                index === at && "bg-foreground/[0.08]",
                                "action" in entry && entry.why && "cursor-default opacity-60"
                            )}
                        >
                            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4">
                                {entry.icon}
                            </span>
                            <span className="max-w-[65%] shrink-0 truncate" title={entry.title}>
                                {entry.title}
                            </span>
                            <span
                                className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                                title={"action" in entry ? entry.why : entry.note}
                            >
                                {"action" in entry ? entry.why : entry.note}
                            </span>
                            <span className="shrink-0 text-[0.6875rem] text-muted-foreground">
                                {t(`bench.palette.${kindOf(entry)}`)}
                            </span>
                        </li>
                    ))}
                    {hits.length === 0 ? (
                        <li className="px-2 py-6 text-center text-sm text-muted-foreground">
                            {t("bench.palette.none")}
                        </li>
                    ) : null}
                </ul>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
