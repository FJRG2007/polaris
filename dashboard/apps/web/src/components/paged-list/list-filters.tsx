"use client";

/**
 * A list's cuts beside its search: in a row where there is room, and behind one
 * button on a phone, so they do not push the list off the screen.
 */

import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";

export function ListFilters({
    label,
    active,
    children
}: {
    label: string;
    /** How many cuts are narrowing the list. */
    active: number;
    children: ReactNode;
}) {
    return (
        <>
            <div className="hidden min-w-0 flex-wrap items-center gap-2 sm:flex">{children}</div>
            <Popover>
                <PopoverTrigger asChild>
                    <Button
                        variant="secondary"
                        className="shrink-0 gap-1.5 sm:hidden"
                        aria-label={active > 0 ? `${label} (${active})` : label}
                    >
                        <SlidersHorizontal className="size-4" aria-hidden />
                        {active > 0 ? <span className="tabular-nums">{active}</span> : null}
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="flex w-64 flex-col gap-2 p-2">
                    {children}
                </PopoverContent>
            </Popover>
        </>
    );
}
