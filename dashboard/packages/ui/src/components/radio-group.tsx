"use client";

/**
 * A list of mutually exclusive choices drawn in the design system: the one
 * radio group the application uses, so no screen falls back to the browser's
 * own round button.
 *
 * Each option is a `role="radio"` button inside a `role="radiogroup"`. Only the
 * chosen option is in the tab order - one stop for the group - and the arrow
 * keys move to the next enabled option and choose it, Home/End reach the ends,
 * which is what a native radio set does. An option may carry a description,
 * announced with it, and a `title` for what its label cannot hold.
 *
 * `plain` is a dot beside its label; `card` is a bordered box that turns primary
 * when chosen, for options that need a sentence of explanation; `row` is the
 * same inside a divided list that owns its own border. Use `SegmentedControl`
 * instead when the choice is two short words that change what is on screen.
 */

import { cn } from "../lib/cn";
import { useId, useRef, type ReactNode } from "react";

export interface RadioOption<T extends string> {
    value: T;
    label: ReactNode;
    /** Smaller text under the label, read out together with it. */
    description?: ReactNode;
    /** Shown on the right of the label, for a value or a badge. */
    trailing?: ReactNode;
    title?: string;
    disabled?: boolean;
}

/** The drawn dot, shared by the group and by rows that build their own choice. */
export function RadioMark({ checked, className }: { checked: boolean; className?: string }) {
    return (
        <span
            aria-hidden="true"
            data-checked={checked ? "true" : "false"}
            className={cn(
                "inline-flex size-4 shrink-0 items-center justify-center rounded-full border bg-field transition-colors",
                checked ? "border-primary bg-primary" : "border-border-strong",
                className
            )}
        >
            <span
                className={cn(
                    "size-1.5 rounded-full bg-primary-foreground transition-opacity",
                    checked ? "opacity-100" : "opacity-0"
                )}
            />
        </span>
    );
}

export function RadioGroup<T extends string>({
    value,
    onValueChange,
    options,
    variant = "plain",
    orientation = "vertical",
    disabled = false,
    className,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy
}: {
    /** Null when none of the options is the current one: nothing reads as chosen. */
    value: T | null;
    onValueChange: (value: T) => void;
    options: readonly RadioOption<T>[];
    variant?: "plain" | "card" | "row";
    orientation?: "vertical" | "horizontal";
    /** Locks the whole group; an option can also be locked on its own. */
    disabled?: boolean;
    className?: string;
    "aria-label"?: string;
    "aria-labelledby"?: string;
}) {
    const group = useId();
    const buttons = useRef<(HTMLButtonElement | null)[]>([]);
    const isOff = (option: RadioOption<T>) => disabled || option.disabled === true;
    const anyActive = options.some((option) => option.value === value && !isOff(option));
    const firstEnabled = options.findIndex((option) => !isOff(option));

    const move = (from: number, delta: number) => {
        const count = options.length;
        for (let step = 1; step <= count; step += 1) {
            const index = (((from + delta * step) % count) + count) % count;
            const option = options[index];
            if (option && !isOff(option)) {
                buttons.current[index]?.focus();
                onValueChange(option.value);
                return;
            }
        }
    };

    return (
        <div
            role="radiogroup"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-disabled={disabled || undefined}
            className={cn(
                "flex min-w-0",
                orientation === "horizontal" ? "flex-row flex-wrap gap-x-4 gap-y-2" : "flex-col",
                orientation === "vertical" && variant !== "row" && "gap-2",
                variant === "row" &&
                    "divide-y divide-border overflow-hidden rounded-lg border border-border",
                className
            )}
        >
            {options.map((option, index) => {
                const checked = option.value === value;
                const off = isOff(option);
                const id = `${group}-${index}`;
                return (
                    <button
                        key={option.value}
                        ref={(node) => {
                            buttons.current[index] = node;
                        }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        aria-labelledby={`${id}-label`}
                        aria-describedby={option.description ? `${id}-hint` : undefined}
                        title={option.title}
                        disabled={off}
                        tabIndex={
                            (checked && !off) || (!anyActive && index === firstEnabled) ? 0 : -1
                        }
                        onClick={() => {
                            if (!checked) onValueChange(option.value);
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowRight" || event.key === "ArrowDown")
                                move(index, 1);
                            else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
                                move(index, -1);
                            else if (event.key === "Home") move(-1, 1);
                            else if (event.key === "End") move(0, -1);
                            else return;
                            event.preventDefault();
                        }}
                        className={cn(
                            "flex min-w-0 items-start gap-2.5 text-start text-sm transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-60",
                            variant === "plain" && "w-fit max-w-full rounded-sm",
                            variant === "card" && "w-full rounded-lg border px-3 py-2",
                            variant === "row" && "w-full px-3 py-2",
                            variant === "card" &&
                                (checked
                                    ? "border-primary bg-primary/5"
                                    : "border-border enabled:hover:bg-muted"),
                            variant === "row" && (checked ? "bg-muted" : "enabled:hover:bg-muted/50")
                        )}
                    >
                        <RadioMark checked={checked} className="mt-0.5" />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span
                                id={`${id}-label`}
                                className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]"
                            >
                                {option.label}
                            </span>
                            {option.description ? (
                                <span
                                    id={`${id}-hint`}
                                    className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]"
                                >
                                    {option.description}
                                </span>
                            ) : null}
                        </span>
                        {option.trailing ? (
                            <span className="shrink-0 self-center">{option.trailing}</span>
                        ) : null}
                    </button>
                );
            })}
        </div>
    );
}
