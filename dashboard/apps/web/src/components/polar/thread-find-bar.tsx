"use client";

/**
 * Find in the conversation, over its whole history: Enter goes to the match
 * above, Shift+Enter to the one below, Escape closes. It is drawn first among
 * the thread's blocks, each wrapped in `data-find="<position>"`; the shown one
 * is scrolled to and outlined, and the words are highlighted where they are on
 * screen.
 */

import { Button } from "@polaris/ui";
import * as find from "@/lib/polar/thread-find";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useConversationLeave } from "@/components/polar/elements/conversation";

const HIGHLIGHT = "polar-find";

/** The places `query` is drawn inside `element`. */
function rangesIn(element: Element, query: string): Range[] {
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const at of find.findOffsets(node.textContent ?? "", query)) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + query.length);
            ranges.push(range);
        }
    }
    return ranges;
}

export function ThreadFindBar({
    texts,
    inputRef,
    onClose
}: {
    /** What each block of the thread says, in the order drawn. */
    texts: readonly string[];
    inputRef: RefObject<HTMLInputElement | null>;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const leave = useConversationLeave();
    const bar = useRef<HTMLDivElement | null>(null);
    const [query, setQuery] = useState("");
    const [picked, setPicked] = useState<number | null>(null);
    const matches = useMemo(() => find.findBlocks(texts, query), [texts, query]);
    const shown = find.keptMatch(matches, picked);
    const wanted = query.trim();

    useEffect(() => inputRef.current?.focus(), [inputRef]);

    // Only a change of match scrolls: a thread still being written does not
    // drag the reader back to it.
    useEffect(() => {
        if (shown === null) return;
        const block = bar.current?.parentElement?.querySelector(`[data-find="${shown}"]`);
        if (!block) return;
        leave();
        block.setAttribute("data-find-current", "");
        block.firstElementChild?.scrollIntoView({ block: "center" });
        return () => block.removeAttribute("data-find-current");
    }, [shown, wanted, leave]);

    useEffect(() => {
        if (typeof CSS === "undefined" || !CSS.highlights || !wanted) return;
        const root = bar.current?.parentElement;
        const ranges = matches.flatMap((index) => {
            const block = root?.querySelector(`[data-find="${index}"]`);
            return block ? rangesIn(block, wanted) : [];
        });
        CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
        return () => {
            CSS.highlights.delete(HIGHLIGHT);
        };
    }, [matches, wanted, texts]);

    const go = (step: 1 | -1) => setPicked(find.nextMatch(matches, shown, step));
    const buttons = [
        ["find.previous", ChevronUp, () => go(-1)],
        ["find.next", ChevronDown, () => go(1)],
        ["find.close", X, onClose]
    ] as const;

    return (
        <div ref={bar} role="search" className="sticky top-0 z-10 flex justify-end">
            <div className="flex w-full min-w-0 max-w-sm items-center gap-1 rounded-lg border border-border bg-elevated p-1 shadow-popover">
                <input
                    ref={inputRef}
                    type="search"
                    value={query}
                    maxLength={200}
                    aria-label={t("find.label")}
                    placeholder={t("find.label")}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            onClose();
                        } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            go(event.shiftKey ? 1 : -1);
                        }
                    }}
                    className="h-7 min-w-0 flex-1 bg-transparent px-2 text-sm text-foreground outline-none placeholder:text-foreground-subtle [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-base"
                />
                <span
                    role="status"
                    className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground"
                >
                    {!wanted
                        ? null
                        : matches.length === 0
                          ? t("find.none")
                          : t("find.count", {
                                at: matches.indexOf(shown!) + 1,
                                total: matches.length
                            })}
                </span>
                {buttons.map(([key, Icon, press]) => (
                    <Button
                        key={key}
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t(key)}
                        disabled={key !== "find.close" && matches.length === 0}
                        onClick={press}
                        className="[@media(pointer:coarse)]:size-11"
                    >
                        <Icon />
                    </Button>
                ))}
            </div>
        </div>
    );
}
