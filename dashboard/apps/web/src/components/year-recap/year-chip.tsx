"use client";

import Link from "next/link";
import { CalendarHeart, X } from "lucide-react";
import { useEffect, useState } from "react";

/** A header entry, so it takes no room from the page; dismissed for good on this device. */
export function YearChip({
    year,
    title,
    dismiss
}: {
    year: number;
    title: string;
    dismiss: string;
}) {
    // The name the strip this replaces stored under, so those dismissals still count.
    const key = `polaris.year-banner.${year}`;
    // Hidden until the browser has said whether it was dismissed, so it never flashes back.
    const [shown, setShown] = useState(false);
    useEffect(() => {
        try {
            setShown(window.localStorage.getItem(key) === null);
        } catch {
            setShown(true);
        }
    }, [key]);
    if (!shown) return null;
    return (
        <span className="inline-flex h-8 shrink-0 items-center rounded-full border border-border">
            <Link
                href="/year"
                prefetch={false}
                title={title}
                aria-label={title}
                className="inline-flex h-full items-center gap-1.5 rounded-s-full ps-2.5 pe-1 text-sm font-medium outline-none hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring"
            >
                <CalendarHeart className="size-4 shrink-0" aria-hidden />
                <span className="tabular-nums">{year}</span>
            </Link>
            <button
                type="button"
                aria-label={dismiss}
                title={dismiss}
                className="inline-flex h-full w-6 items-center justify-center rounded-e-full text-muted-foreground outline-none hover:bg-card-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                    setShown(false);
                    try {
                        window.localStorage.setItem(key, "1");
                    } catch {
                        // Private mode: it comes back on the next load.
                    }
                }}
            >
                <X className="size-3.5" aria-hidden />
            </button>
        </span>
    );
}
