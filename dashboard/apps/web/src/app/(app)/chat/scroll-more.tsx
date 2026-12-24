"use client";

import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";

/**
 * The end of a list that grows as it is scrolled, the way the GIF tab does:
 * the next page is asked for as this comes into view, with no button to press,
 * and a spinner shows while it loads. Used by the soundboard's online library
 * and the add-sound dialog's MyInstants tab.
 */
export function ScrollMore({
    root,
    loading,
    onMore
}: {
    /** The scrolling box the list sits in. */
    root: React.RefObject<HTMLElement | null>;
    loading: boolean;
    onMore: () => void;
}) {
    const sentinel = useRef<HTMLDivElement>(null);
    const latest = useRef(onMore);
    useEffect(() => {
        latest.current = onMore;
    });
    // Watched afresh after every page: a page too short to fill the box leaves
    // the end in view, and a watcher only speaks when that changes.
    useEffect(() => {
        const node = sentinel.current;
        if (loading || !node || typeof IntersectionObserver === "undefined") return;
        const watcher = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) latest.current();
            },
            { root: root.current, rootMargin: "120px" }
        );
        watcher.observe(node);
        return () => watcher.disconnect();
    }, [root, loading]);
    return (
        <div ref={sentinel} aria-hidden={!loading} className="flex min-h-6 items-center justify-center py-1">
            {loading && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
        </div>
    );
}
