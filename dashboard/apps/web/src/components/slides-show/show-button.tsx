"use client";

/** A control on the black surface of a slide show. */

import type { ReactNode } from "react";
import { Button, cn } from "@polaris/ui";

export function ShowButton({
    label,
    disabled,
    pressed,
    onClick,
    children
}: {
    label: string;
    disabled?: boolean;
    /** Set for a switch, which stays lit while it is on. */
    pressed?: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={pressed}
            title={label}
            disabled={disabled}
            onClick={onClick}
            className={cn(
                "size-8 text-white hover:bg-white/15 hover:text-white",
                pressed && "bg-white/25"
            )}
        >
            {children}
        </Button>
    );
}
