"use client";

import { useId, type ReactNode } from "react";

/** A headed group of panels, so a section of the screen reads as parts rather than a pile of cards. */
export function AnalyticsSection({ title, children }: { title: string; children: ReactNode }) {
    const id = useId();
    return (
        <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
            <h2 id={id} className="text-sm font-semibold text-foreground">
                {title}
            </h2>
            {children}
        </section>
    );
}
