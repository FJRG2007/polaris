"use client";

/**
 * The card grid with only the rows near the screen drawn, so a place with tens
 * of thousands of devices scrolls like one with ten. The page itself scrolls;
 * the rows are laid out the way the grid they replace places its cards.
 */

import { cn } from "@polaris/ui";
import { GRID_CLASS } from "./device-cards";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A card's height before it is measured. */
const ROW_HEIGHT = 140;
/** Rows from the end at which the next page is asked for. */
const PREFETCH_ROWS = 4;

export interface GridCard {
    readonly key: string;
    /** Columns it takes. */
    readonly span: 1 | 2;
}

/** The columns `GRID_CLASS` has at a window this wide. */
export function columnsAt(width: number): number {
    return width >= 1280 ? 5 : width >= 1024 ? 4 : width >= 640 ? 3 : 2;
}

/** Cards in rows as the grid places them: one that does not fit starts the next. */
export function packRows<T extends GridCard>(cards: readonly T[], columns: number): T[][] {
    const rows: T[][] = [];
    let free = 0;
    for (const card of cards) {
        if (card.span > free) {
            rows.push([]);
            free = columns;
        }
        rows[rows.length - 1]!.push(card);
        free -= card.span;
    }
    return rows;
}

function scrollerOf(element: HTMLElement): HTMLElement {
    for (let at = element.parentElement; at; at = at.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) return at;
    }
    return document.documentElement;
}

export function VirtualCardGrid<T extends GridCard>({
    cards,
    render,
    onEnd
}: {
    cards: readonly T[];
    render: (card: T) => ReactNode;
    /** The last rows are in sight. */
    onEnd?: () => void;
}) {
    const box = useRef<HTMLDivElement>(null);
    const [columns, setColumns] = useState(2);
    const [placed, setPlaced] = useState<{ scroller: HTMLElement; margin: number } | null>(null);

    useLayoutEffect(() => {
        const measure = () => {
            setColumns(columnsAt(window.innerWidth));
            const element = box.current;
            if (!element) return;
            const scroller = scrollerOf(element);
            const top =
                scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top;
            const margin = Math.round(
                element.getBoundingClientRect().top - top + scroller.scrollTop
            );
            setPlaced((before) =>
                before && before.scroller === scroller && before.margin === margin
                    ? before
                    : { scroller, margin }
            );
        };
        measure();
        window.addEventListener("resize", measure);
        // Anything above that grows or shrinks moves where the rows start.
        const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
        if (box.current?.parentElement) watch?.observe(box.current.parentElement);
        return () => {
            window.removeEventListener("resize", measure);
            watch?.disconnect();
        };
    }, []);

    const rows = packRows(cards, columns);
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => placed?.scroller ?? null,
        estimateSize: () => ROW_HEIGHT,
        getItemKey: (index) => rows[index]?.[0]?.key ?? index,
        scrollMargin: placed?.margin ?? 0,
        initialRect: { width: 1024, height: 800 },
        overscan: 4,
        // The document scrolls the window, not its own element.
        ...(placed?.scroller === document.documentElement
            ? {
                  observeElementRect: (_, report) => {
                      const read = () =>
                          report({ width: window.innerWidth, height: window.innerHeight });
                      read();
                      window.addEventListener("resize", read);
                      return () => window.removeEventListener("resize", read);
                  },
                  observeElementOffset: (_, report) => {
                      const read = () => report(window.scrollY, false);
                      read();
                      window.addEventListener("scroll", read, { passive: true });
                      return () => window.removeEventListener("scroll", read);
                  }
              }
            : {})
    });
    const drawn = virtualizer.getVirtualItems();
    const last = drawn[drawn.length - 1]?.index ?? -1;

    useEffect(() => {
        if (onEnd && last >= rows.length - PREFETCH_ROWS) onEnd();
    }, [last, rows.length, onEnd]);

    return (
        <div
            ref={box}
            className="relative min-w-0"
            style={{ height: virtualizer.getTotalSize() }}
        >
            {drawn.map((item) => (
                <ul
                    key={item.key}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    className={cn(GRID_CLASS, "absolute inset-x-0 top-0 pb-3")}
                    style={{
                        transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`
                    }}
                >
                    {rows[item.index]?.map(render)}
                </ul>
            ))}
        </div>
    );
}
