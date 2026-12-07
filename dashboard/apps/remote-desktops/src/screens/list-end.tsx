"use client";

/**
 * The end of a list that grows as somebody scrolls: an invisible mark that asks
 * for the next page once it comes near the screen, a spinner while that page is
 * on its way, and a Try again when it failed (a failed page is not asked for
 * again by itself, or a dead connection would be asked forever).
 *
 * The watcher is made anew whenever loading stops, and a new watcher reports at
 * once when the mark is already in sight - so a page too short to fill the
 * screen still asks for the one after it.
 */

import { Button } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";

/** How far below the screen the next page starts loading. */
const AHEAD = "400px";

export function ListEnd({
    hasMore,
    loading,
    failed,
    onMore,
    retryLabel
}: {
    hasMore: boolean;
    loading: boolean;
    /** The sentence the last page failed with, or null. */
    failed: string | null;
    onMore: () => void;
    retryLabel: string;
}) {
    const mark = useRef<HTMLDivElement>(null);
    const ask = useRef(onMore);
    ask.current = onMore;
    const armed = hasMore && !loading && failed === null;

    useEffect(() => {
        const element = mark.current;
        if (!armed || !element || typeof IntersectionObserver === "undefined") return;
        const watcher = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && ask.current(), {
            rootMargin: AHEAD
        });
        watcher.observe(element);
        return () => watcher.disconnect();
    }, [armed]);

    if (!hasMore) return null;
    return (
        <div ref={mark} className="flex min-h-10 flex-wrap items-center justify-center gap-2 py-2 text-sm text-muted-foreground">
            {failed !== null ? (
                <>
                    <span className="min-w-0 basis-full text-center sm:basis-auto">{failed}</span>
                    <Button variant="outline" size="sm" onClick={onMore}>
                        {retryLabel}
                    </Button>
                </>
            ) : loading ? (
                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
            ) : null}
        </div>
    );
}
