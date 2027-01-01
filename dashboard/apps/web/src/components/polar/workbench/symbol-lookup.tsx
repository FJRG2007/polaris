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
