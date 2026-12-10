"use client";

/**
 * The marketplace's cards, drawn a window at a time and paged by scrolling.
 *
 * The shell's content area is what scrolls (see shellScroller), so the card
 * rows are windowed against it, offset by where the grid starts inside it;
 * above and below the drawn rows sit two empty blocks the height of everything
 * not drawn. Rows are measured once drawn, so a card that wraps takes the room
 * it needs. After the last row a sentinel watches for the end: when it comes
 * within a screen of the viewport the next page is asked for, and a row of
 * skeleton cards holds the place while it loads.
 */

import { shellScroller } from "@polaris/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ModelCardSkeleton } from "@/components/polar/model-market-skeleton";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A card's height before it is measured, plus the gap under its row. */
const ROW_ESTIMATE = 300;
/** Width at which the grid goes from one column to two. */
const TWO_COLUMNS_FROM = 560;

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function ModelGrid<T extends { id: string }>({ items, renderCard, hasMore, loading, onMore, dimmed }: {
    items: readonly T[];
    renderCard: (item: T) => ReactNode;
    hasMore: boolean;
    /** A page is on its way: the sentinel waits, a row of skeletons shows. */
    loading: boolean;
    onMore: () => void;
    /** The list is being replaced by a new search; the old cards stay, faded. */
    dimmed: boolean;
}) {
    const host = useRef<HTMLDivElement>(null);
    const sentinel = useRef<HTMLDivElement>(null);
    const [margin, setMargin] = useState(0);
    const [columns, setColumns] = useState(2);

    // Where the grid starts inside the scrolling area, and how wide it is.
    useIsomorphicLayoutEffect(() => {
        const measure = () => {
            const element = host.current;
            if (!element) return;
            setColumns(element.clientWidth >= TWO_COLUMNS_FROM || element.clientWidth === 0 ? 2 : 1);
            const scroller = shellScroller(element);
            if (!scroller) return;
            setMargin(element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
        };
        measure();
        window.addEventListener("resize", measure);
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
        if (host.current) observer?.observe(host.current);
        return () => {
            window.removeEventListener("resize", measure);
            observer?.disconnect();
        };
    }, []);

    const rows = Math.ceil(items.length / columns);
    const virtualizer = useVirtualizer({
        count: rows,
        getScrollElement: () => (host.current ? shellScroller(host.current) : null),
        estimateSize: () => ROW_ESTIMATE,
        overscan: 3,
        scrollMargin: margin,
        getItemKey: (index) => items[index * columns]?.id ?? index,
        // A screenful before anything is measured, so the first paint is cards.
        initialRect: { width: 1280, height: 1000 }
    });
    const drawn = virtualizer.getVirtualItems();
    const last = drawn[drawn.length - 1];
    const above = drawn[0] ? drawn[0].start - margin : 0;
    const below = last ? virtualizer.getTotalSize() - (last.end - margin) : 0;

    // The sentinel is observed anew after every page, so one still in view
    // (a tall screen, a short page) asks again.
    useEffect(() => {
        const node = sentinel.current;
        if (!node || !hasMore || loading || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) onMore();
            },
            { rootMargin: "100% 0px" }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [hasMore, loading, onMore, items.length]);

    return (
        <div ref={host} aria-busy={dimmed || loading} className={dimmed ? "opacity-60 transition-opacity" : "transition-opacity"}>
            {above > 0 ? <div aria-hidden style={{ height: above }} /> : null}
            {drawn.map((row) => (
                <div
                    key={row.key}
                    ref={virtualizer.measureElement}
                    data-index={row.index}
                    className="grid gap-3 pb-3"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                    {items.slice(row.index * columns, row.index * columns + columns).map((item) => (
                        <div key={item.id} className="min-w-0">{renderCard(item)}</div>
                    ))}
                </div>
            ))}
            {below > 0 ? <div aria-hidden style={{ height: below }} /> : null}
            {loading && !dimmed ? (
                <div className="grid gap-3 pb-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                    {Array.from({ length: columns }, (_, at) => <ModelCardSkeleton key={at} />)}
                </div>
            ) : null}
            <div ref={sentinel} aria-hidden className="h-px" />
        </div>
    );
}
