/**
 * The bar that holds a page's Save, Discard or Create while the form above it
 * scrolls: a floating card a step clear of the page's edges, never a strip
 * glued to the bottom of the window.
 *
 * Sticky, not fixed, so it takes its own space at the end of the form: scrolled
 * to the bottom it sits under the last field instead of over it, and a page
 * needs no padding of its own to keep that field reachable. It floats only
 * while the form runs on under it.
 *
 * `status` is the line on the start side - what is waiting, why Save is held,
 * what went wrong - and wraps above the buttons when the width runs out, so a
 * long translation never squeezes them. `above` is a full-width row for the
 * rare bar that also carries a notice of its own. The children are the
 * buttons. The site keeps its own words and roles; this only draws the frame.
 */

import { cn } from "../lib/cn";
import type { HTMLAttributes, ReactNode } from "react";

export function FloatingSaveBar({
    status,
    above,
    children,
    className,
    ...rest
}: {
    /** The line beside the buttons. */
    status?: ReactNode;
    /** A full-width row over the status and the buttons. */
    above?: ReactNode;
    /** The buttons. */
    children?: ReactNode;
    className?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
    return (
        <div
            data-floating-save-bar
            {...rest}
            className={cn(
                "sticky bottom-[calc(0.75rem+var(--safe-bottom))] z-20 mt-2 flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-lg border border-border-strong bg-elevated px-3 py-2 shadow-popover",
                className
            )}
        >
            {above ? <div className="flex min-w-0 basis-full flex-col gap-2">{above}</div> : null}
            {status ? (
                <div className="min-w-0 flex-[1_1_12rem] break-words text-xs text-muted-foreground">
                    {status}
                </div>
            ) : null}
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
                {children}
            </div>
        </div>
    );
}
