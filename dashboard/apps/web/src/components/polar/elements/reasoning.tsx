"use client";

/**
 * Reasoning: the model's thinking. While it streams, a few lines of it pass by
 * under a line that says what it is on; once it moves on it folds to that
 * line, and opens whole.
 *
 * Ported from AI Elements (github.com/vercel/ai-elements,
 * packages/elements/src/reasoning.tsx at ca8be60), Apache-2.0 - see the
 * LICENSE beside this file. Changed: Tailwind 3 and Polaris tokens, a plain
 * button and region instead of the Radix collapsible, words from the catalog,
 * the passing lines and the line that says what it is on.
 */

import { cn } from "@polaris/ui";
import { ChevronRight, Lightbulb } from "lucide-react";
import { thoughtLine, withoutHeadings } from "@/lib/polar/thoughts";
import { RichText } from "@/components/rich-text/rich-text";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Shimmer } from "@/components/polar/elements/shimmer";
import { BusyVerb } from "@/components/polar/elements/busy-verb";
import { useTranslations } from "@/components/i18n/i18n-provider";

function Words({ text }: { text: string }) {
    return (
        <RichText
            value={text}
            remoteImages={false}
            className="min-w-0 text-xs leading-5 text-muted-foreground [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_strong]:font-medium"
        />
    );
}

export function Reasoning({
    isStreaming,
    text,
    alone = false,
    className
}: {
    isStreaming: boolean;
    text: string;
    /** All the work there is: the line above says what it is on, so its words
     *  show without another to open. */
    alone?: boolean;
    className?: string;
}) {
    const t = useTranslations("polar");
    const id = useId();
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const line = useMemo(() => thoughtLine(text), [text]);
    const passing = isStreaming && !open;

    useEffect(() => {
        if (passing && box.current) box.current.scrollTop = box.current.scrollHeight;
    }, [passing, text]);

    if (alone && !isStreaming) return <Words text={text} />;
    return (
        <div className={cn("w-full min-w-0 text-xs text-muted-foreground", className)}>
            {alone ? null : (
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={id}
                    onClick={() => setOpen(!open)}
                    className="flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-start hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-9"
                >
                    <Lightbulb className="size-3.5 shrink-0" aria-hidden />
                    {isStreaming ? (
                        <Shimmer className="min-w-0 truncate">{line ?? <BusyVerb />}</Shimmer>
                    ) : (
                        <span className="min-w-0 truncate" title={line ?? undefined}>
                            {line ?? t("reasoning")}
                        </span>
                    )}
                    <ChevronRight
                        className={cn(
                            "size-3.5 shrink-0 transition-transform duration-fast",
                            open && "rotate-90"
                        )}
                        aria-hidden
                    />
                </button>
            )}
            {passing ? (
                <div
                    id={id}
                    ref={box}
                    data-passing
                    className={cn(
                        "mt-1 max-h-24 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_2rem)]",
                        !alone && "ps-6"
                    )}
                >
                    {/* Its titles are the line above. */}
                    <Words text={withoutHeadings(text)} />
                </div>
            ) : open ? (
                <div id={id} className="mt-1 ps-6">
                    <Words text={text} />
                </div>
            ) : null}
        </div>
    );
}
