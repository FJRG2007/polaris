"use client";

import Link from "next/link";
import { Button } from "@polaris/ui";
import { CalendarHeart, X } from "lucide-react";
import { useEffect, useState } from "react";

export function YearBannerStrip({
    year,
    title,
    open,
    dismiss
}: {
    year: number;
    title: string;
    open: string;
    dismiss: string;
}) {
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
        <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-border bg-background px-4 py-2.5">
            <CalendarHeart className="size-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1 basis-40 truncate text-sm font-medium" title={title}>
                {title}
            </p>
            <Button asChild size="sm">
                <Link href="/year" prefetch={false}>
                    {open}
                </Link>
            </Button>
            <Button
                size="sm"
                variant="ghost"
                aria-label={dismiss}
                title={dismiss}
                onClick={() => {
                    setShown(false);
                    try {
                        window.localStorage.setItem(key, "1");
                    } catch {
                        // Private mode: it comes back on the next load.
                    }
                }}
            >
                <X className="size-4" aria-hidden />
            </Button>
        </div>
    );
}
