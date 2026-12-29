"use client";

/**
 * A color as one field in a form: a swatch with its hex that opens the
 * product's own picker in a popover. What a form uses where `ColorPicker`
 * would be too big to sit open, and the replacement for `<input type="color">`,
 * which opens the operating system's dialog.
 */

import { cn } from "../lib/cn";
import { ChevronDown } from "lucide-react";
import { ColorPicker } from "./color-picker";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export function ColorField({
    value,
    onChange,
    label,
    invalid,
    disabled,
    className
}: {
    /** Six hex digits with a hash. */
    value: string;
    onChange: (hex: string) => void;
    /** Names the field to assistive technology, and the picker inside. */
    label: string;
    invalid?: boolean;
    disabled?: boolean;
    className?: string;
}) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    aria-invalid={invalid || undefined}
                    disabled={disabled}
                    className={cn(
                        "flex h-9 min-w-0 items-center gap-2 rounded-md border border-border bg-background px-2 text-start text-sm text-foreground transition-colors hover:border-border-strong focus-visible:border-border-strong focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger",
                        className
                    )}
                >
                    <span
                        aria-hidden="true"
                        className="size-5 shrink-0 rounded border border-border"
                        style={{ backgroundColor: value }}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={value}>{value}</span>
                    <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(18rem,calc(100vw-1rem))]">
                <ColorPicker value={value} onChange={onChange} label={label} />
            </PopoverContent>
        </Popover>
    );
}
