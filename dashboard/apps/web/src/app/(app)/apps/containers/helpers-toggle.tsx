"use client";

/** Opens and closes the helpers listed under the container they serve. */

import { Button } from "@polaris/ui";
import { ChevronDown, ChevronRight } from "lucide-react";

export function HelpersToggle({
    open,
    label,
    onToggle
}: {
    open: boolean;
    label: string;
    onToggle: () => void;
}) {
    return (
        <Button
            size="sm"
            variant="ghost"
            className="tap-target h-6 shrink-0 gap-1 px-1.5 text-xs text-muted-foreground"
            aria-expanded={open}
            onClick={onToggle}
        >
            {open ? (
                <ChevronDown className="size-3.5 shrink-0" />
            ) : (
                <ChevronRight className="size-3.5 shrink-0 rtl:rotate-180" />
            )}
            {label}
        </Button>
    );
}
