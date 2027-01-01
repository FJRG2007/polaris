"use client";

/**
 * A small on/off switch. Accessible (role="switch" + aria-checked) and keyboard-
 * operable as a button. Controlled: the parent owns the boolean and gets the next
 * value from onChange.
 */

import { cn } from "../lib/cn";

export function Switch({
    checked,
    onChange,
    disabled,
    "aria-label": ariaLabel,
    "aria-describedby": describedBy
}: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
    "aria-label"?: string;
    /** What else a reader should hear about it - why it is off limits, say. */
    "aria-describedby"?: string;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            aria-describedby={describedBy}
            disabled={disabled}
            onClick={() => onChange(!checked)}
            className={cn(
                // The area a finger can hit reaches past the drawing.
                "after:absolute after:-inset-x-1 after:-inset-y-3 after:hidden [@media(pointer:coarse)]:after:block",
                "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50",
                // Off is a track of its own in every theme, never the page's grey.
                checked ? "bg-primary" : "bg-foreground/50"
            )}
        >
            <span
                className={cn(
                    "inline-block size-4 rounded-full bg-white shadow transition-transform",
                    checked ? "translate-x-[1.125rem] rtl:-translate-x-[1.125rem]" : "translate-x-0.5 rtl:-translate-x-0.5"
                )}
            />
        </button>
    );
}
