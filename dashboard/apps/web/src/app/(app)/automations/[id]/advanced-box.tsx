"use client";

/**
 * A fold for what an automation rarely needs: how runs overlap, how many may
 * start, the network it may reach, the steps that run at the very end. Closed
 * unless it holds something already set, so the page a reader sees first
 * carries only the everyday settings.
 */

import { cn } from "@polaris/ui";
import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

export function AdvancedBox({
    title,
    hint,
    defaultOpen = false,
    children
}: {
    title: string;
    hint?: string;
    defaultOpen?: boolean;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(defaultOpen);
    const bodyId = useId();
    return (
        <section className="rounded-lg border border-border">
            <button
                type="button"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => setOpen(!open)}
                className="flex w-full min-w-0 items-start gap-2 rounded-lg p-3 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
                <ChevronRight
                    aria-hidden="true"
                    className={cn(
                        "mt-0.5 size-4 shrink-0 transition-transform",
                        open && "rotate-90"
                    )}
                />
                <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">{title}</span>
                    {hint ? (
                        <span className="block break-words text-xs text-muted-foreground">
                            {hint}
                        </span>
                    ) : null}
                </span>
            </button>
            <div
                id={bodyId}
                hidden={!open}
                className="min-w-0 space-y-4 border-t border-border p-3"
            >
                {children}
            </div>
        </section>
    );
}
