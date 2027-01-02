"use client";

/**
 * Go to a definition and find references from the word under the cursor, by
 * searching the checkout, with the way back.
 */

import * as ui from "@polaris/ui";
import { usePolarPane } from "./pane";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import * as symbols from "@/lib/polar/workbench/symbols";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import type { FoundFile } from "@/lib/agents/checkout-search";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as checkout from "@/components/agents/sessions/checkout-client";

export interface LookUp {
    word: string;
    line: number;
    want: "definition" | "references";
}

/** Where each session's reader has been; it lasts as long as the tab. */
const trails = new Map<string, symbols.Trail>();
const trailOf = (sessionId: string) => trails.get(sessionId) ?? { back: [], forward: [] };

const MOST_SHOWN = 100;

export function useSymbolJumps(sessionId: string, path: string) {
    const pane = usePolarPane();
    const go = (place: symbols.Place) => {
        drafts.goToLine(drafts.fileKey(sessionId, place.path), place.line);
        if (place.path !== path) pane?.open({ kind: "file", sessionId, path: place.path });
    };
    return {
        jump(from: number, place: symbols.Place) {
            trails.set(sessionId, symbols.jumped(trailOf(sessionId), { path, line: from }));
            go(place);
        },
        step(from: number, to: "back" | "forward") {
            const next = symbols.stepped(trailOf(sessionId), { path, line: from }, to);
            if (!next) return;
            trails.set(sessionId, next.trail);
            go(next.place);
        },
        can: (to: "back" | "forward") => trailOf(sessionId)[to].length > 0
    };
}

export function SymbolResults({
    sessionId,
    asked,
    onPick,
    onClose
}: {
    sessionId: string;
    asked: LookUp;
    onPick: (place: symbols.Place) => void;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [found, setFound] = useState<(symbols.Place & { text: string })[] | null>(null);
    const [failed, setFailed] = useState(false);
    const picked = useRef(onPick);
    picked.current = onPick;

    useEffect(() => {
        const controller = new AbortController();
        setFound(null);
        setFailed(false);
        checkout
            .searchFiles(
                sessionId,
                { text: asked.word, where: "", matchCase: true, word: true, regexp: false },
                controller.signal
            )
            .then((answer) => {
                if (!answer.ok) return setFailed(true);
                const files = (answer as { files: readonly FoundFile[] }).files;
                const all = files.flatMap((file) =>
                    file.lines.map((hit) => ({
                        path: file.path,
                        line: hit.line,
                        text: `${hit.before}${hit.match}${hit.after}`
                    }))
                );
                const defined = all.filter((hit) => symbols.definesWord(hit.text, asked.word));
                const shown = asked.want === "definition" && defined.length ? defined : all;
                // One definition, and not the line being asked from: go there.
                if (asked.want === "definition" && defined.length === 1)
                    picked.current(defined[0]!);
                setFound(shown.slice(0, MOST_SHOWN));
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [sessionId, asked]);

    return (
        <section
            aria-label={t(`bench.symbols.${asked.want}`)}
            className="flex max-h-48 shrink-0 flex-col border-b border-border text-xs"
        >
            <div className="flex items-center gap-2 px-3 py-1 text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">
                    {t("bench.symbols.title", { word: asked.word })}
                </span>
                <ui.Button
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={t("bench.close")}
                    onClick={onClose}
                >
                    <X className="size-3.5" />
                </ui.Button>
            </div>
            {failed ? (
                <p role="alert" className="px-3 pb-2 text-danger-ink">
                    {t("bench.symbols.failed")}
                </p>
            ) : !found ? (
                <ui.Skeleton className="mx-3 mb-2 h-4" />
            ) : found.length === 0 ? (
                <p className="px-3 pb-2">{t("bench.symbols.none")}</p>
            ) : (
                <ul className="min-h-0 overflow-y-auto overscroll-contain">
                    {found.map((hit) => (
                        <li key={`${hit.path}:${hit.line}`}>
                            <button
                                type="button"
                                className="flex min-h-6 w-full min-w-0 gap-2 px-3 text-start hover:bg-foreground/[0.08] focus-visible:bg-foreground/[0.08] focus-visible:outline-none [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
                                onClick={() => onPick(hit)}
                            >
                                <span className="max-w-[40%] shrink-0 truncate font-mono text-muted-foreground" dir="ltr">
                                    {hit.path}:{hit.line}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-mono" dir="ltr">
                                    {hit.text.trim()}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

/** Go to a symbol anywhere in the checkout, by part of its name. */
export function SymbolPicker({
    sessionId,
    onPick,
    onClose
}: {
    sessionId: string;
    onPick: (place: symbols.Place) => void;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<(symbols.Place & { name: string })[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [failed, setFailed] = useState(false);
    const [at, setAt] = useState(0);
    const pattern = symbols.symbolPattern(query);

    useEffect(() => {
        setAt(0);
        setFailed(false);
        setFound(null);
        if (!pattern) return setSearching(false);
        const controller = new AbortController();
        setSearching(true);
        // Typing is let settle: every search reads the whole checkout.
        const timer = window.setTimeout(() => {
            checkout
                .searchFiles(
                    sessionId,
                    { text: pattern, where: "", matchCase: false, word: false, regexp: true },
                    controller.signal
                )
                .then((answer) => {
                    if (controller.signal.aborted) return;
                    setSearching(false);
                    if (!answer.ok) return setFailed(true);
                    const files = (answer as { files: readonly FoundFile[] }).files;
                    setFound(
                        files
                            .flatMap((file) =>
                                file.lines.flatMap((hit) => {
                                    const text = `${hit.before}${hit.match}${hit.after}`;
                                    const name = symbols.declaredName(text, query);
                                    return name ? [{ path: file.path, line: hit.line, name }] : [];
                                })
                            )
                            .slice(0, MOST_SHOWN)
                    );
                })
                .catch(() => {
                    if (controller.signal.aborted) return;
                    setSearching(false);
                    setFailed(true);
                });
        }, 300);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [pattern, query, sessionId]);

    const pick = (place: symbols.Place) => {
        onPick(place);
        onClose();
    };
    return (
        <section
            aria-label={t("bench.symbols.go")}
            className="flex max-h-64 shrink-0 flex-col gap-1 border-b border-border py-1 text-xs"
            onKeyDown={(event) => {
                if (event.key === "Escape") onClose();
                else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    const count = found?.length ?? 0;
                    if (!count) return;
                    setAt((at + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
                } else if (event.key === "Enter" && found?.[at]) pick(found[at]!);
                else return;
                event.preventDefault();
                event.stopPropagation();
            }}
        >
            <div className="flex items-center gap-2 px-3">
                <ui.Input
                    autoFocus
                    dir="ltr"
                    className="h-8 min-w-0 flex-1 font-mono"
                    maxLength={64}
                    aria-label={t("bench.symbols.go")}
                    placeholder={t("bench.symbols.typeName")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value.trim())}
                />
                <ui.Button
                    size="icon"
                    variant="ghost"
                    className="size-6 shrink-0"
                    aria-label={t("bench.close")}
                    onClick={onClose}
                >
                    <X className="size-3.5" />
                </ui.Button>
            </div>
            {failed ? (
                <p role="alert" className="px-3 text-danger-ink">
                    {t("bench.symbols.failed")}
                </p>
            ) : searching ? (
                <ui.Skeleton className="mx-3 h-4" />
            ) : !found ? null : found.length === 0 ? (
                <p className="px-3">{t("bench.symbols.none")}</p>
            ) : (
                <ul className="min-h-0 overflow-y-auto overscroll-contain">
                    {found.map((hit, index) => (
                        <li key={`${hit.path}:${hit.line}`}>
                            <button
                                type="button"
                                aria-current={index === at}
                                ref={(node) => {
                                    if (index === at) node?.scrollIntoView({ block: "nearest" });
                                }}
                                className={ui.cn(
                                    "flex min-h-6 w-full min-w-0 items-center gap-2 px-3 text-start hover:bg-foreground/[0.08] focus-visible:bg-foreground/[0.08] focus-visible:outline-none [@media(pointer:coarse)]:min-h-11",
                                    index === at && "bg-foreground/[0.08]"
                                )}
                                onClick={() => pick(hit)}
                            >
                                <span className="min-w-0 flex-1 truncate font-mono" dir="ltr">
                                    {hit.name}
                                </span>
                                <span
                                    className="max-w-[55%] shrink-0 truncate font-mono text-muted-foreground"
                                    dir="ltr"
                                >
                                    {hit.path}:{hit.line}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

export function TrailButtons({
    jumps,
    line,
    className
}: {
    jumps: ReturnType<typeof useSymbolJumps>;
    line: () => number;
    className: string;
}) {
    const t = useTranslations("polar");
    return (
        <>
            {(
                [
                    ["back", ArrowLeft],
                    ["forward", ArrowRight]
                ] as const
            ).map(([to, Icon]) =>
                jumps.can(to) ? (
                    <button
                        key={to}
                        type="button"
                        className={className}
                        aria-label={t(`bench.symbols.${to}`)}
                        title={t(`bench.symbols.${to}`)}
                        onClick={() => jumps.step(line(), to)}
                    >
                        <Icon />
                    </button>
                ) : null
            )}
        </>
    );
}
