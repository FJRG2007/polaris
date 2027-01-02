"use client";

/**
 * Select primitive built on Radix. Replaces the raw <select>/<option> elements
 * scattered across the dashboard with a styled, keyboard-accessible listbox that
 * matches the design system (typeahead, arrow-key navigation, ARIA semantics).
 *
 * Two ways to use it:
 *  - Ergonomic form: <Select value onValueChange options placeholder /> - covers
 *    almost every call site, where the options are a flat list of value/label
 *    (with an optional per-option icon).
 *  - Composable form: the exported Radix parts (SelectRoot, SelectTrigger,
 *    SelectContent, SelectItem, ...) for the rare case that needs groups or
 *    custom item markup.
 *
 * Radix forbids an empty-string item value, so a "nothing selected" state is
 * expressed with `value=""` plus a `placeholder` rather than a blank option.
 */

import { cn } from "../lib/cn";
import { MENU_SEPARATOR } from "../lib/menu-separator";
import { FLOATING_MOTION } from "../lib/motion";
import { useUiStrings } from "../lib/ui-strings";
import { Check, ChevronDown } from "lucide-react";
import * as RadixSelect from "@radix-ui/react-select";
import { SearchableSelect } from "./searchable-select";
import { useOverflowMarquee } from "../lib/overflow-marquee";
import { clearOfWindowControls } from "../shell/window-controls";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef, type ReactNode } from "react";

export const SelectRoot = RadixSelect.Root;
export const SelectGroup = RadixSelect.Group;
export const SelectValue = RadixSelect.Value;

export const SelectTrigger = forwardRef<
    ElementRef<typeof RadixSelect.Trigger>,
    ComponentPropsWithoutRef<typeof RadixSelect.Trigger>
>(({ className, children, ...props }, ref) => (
    <RadixSelect.Trigger
        ref={ref}
        className={cn(
            // The value renders as a flex row (icon beside label), which is why the
            // label carries the truncation: `line-clamp` cannot apply to a flex box.
            // A value that is bare text has no label to carry it, so that one is a
            // block and truncates itself; either way it is clipped at the chevron
            // rather than running under it. An icon that only keeps the menu's
            // rows aligned (`data-icon-placeholder`) has nothing to say here.
            "group flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-field px-2.5 text-[0.8125rem] transition-colors duration-fast placeholder:text-foreground-subtle hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-foreground-subtle data-[state=open]:border-border-strong [&>span]:flex [&>span]:min-w-0 [&>span]:items-center [&>span]:gap-2 [&>span]:truncate [&>span:not(:has(>*))]:!block [&>span>span]:min-w-0 [&>span>span]:truncate [&_[data-icon-placeholder]]:hidden",
            className
        )}
        {...props}
    >
        {children}
        <RadixSelect.Icon asChild>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180" />
        </RadixSelect.Icon>
    </RadixSelect.Trigger>
));
SelectTrigger.displayName = "SelectTrigger";

export const SelectContent = forwardRef<
    ElementRef<typeof RadixSelect.Content>,
    ComponentPropsWithoutRef<typeof RadixSelect.Content>
>(({ className, children, position = "popper", collisionPadding = 10, ...props }, ref) => {
    useOverflowMarquee();
    return (
        <RadixSelect.Portal>
            <RadixSelect.Content
                ref={ref}
                position={position}
                sideOffset={position === "popper" ? 6 : undefined}
                // Radix's own margin, plus the band the desktop app's window buttons take.
                collisionPadding={
                    position === "popper"
                        ? clearOfWindowControls(collisionPadding)
                        : collisionPadding
                }
                className={cn(
                    "relative z-50 max-h-[--radix-select-content-available-height] min-w-[8rem] overflow-hidden rounded-lg border border-border-strong bg-elevated text-foreground shadow-popover",
                    FLOATING_MOTION,
                    // The menu starts at the trigger's width but is allowed to grow
                    // past it: a narrow trigger must not clip the option it names.
                    // Capped to the viewport so a long option cannot push it off screen.
                    position === "popper" &&
                        "min-w-[--radix-select-trigger-width] max-w-[calc(100vw-2rem)]",
                    className
                )}
                {...props}
            >
                <RadixSelect.Viewport className="max-h-72 overflow-y-auto overscroll-contain p-1">
                    {children}
                </RadixSelect.Viewport>
            </RadixSelect.Content>
        </RadixSelect.Portal>
    );
});
SelectContent.displayName = "SelectContent";

export const SelectLabel = forwardRef<
    ElementRef<typeof RadixSelect.Label>,
    ComponentPropsWithoutRef<typeof RadixSelect.Label>
>(({ className, ...props }, ref) => (
    <RadixSelect.Label
        ref={ref}
        className={cn(
            "px-2 py-1 text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle",
            className
        )}
        {...props}
    />
));
SelectLabel.displayName = "SelectLabel";

export const SelectItem = forwardRef<
    ElementRef<typeof RadixSelect.Item>,
    ComponentPropsWithoutRef<typeof RadixSelect.Item> & { icon?: ReactNode }
>(({ className, children, icon, ...props }, ref) => (
    <RadixSelect.Item
        ref={ref}
        className={cn(
            // `data-[highlighted]` and not only `focus:`. A menu item takes real
            // DOM focus when the pointer reaches it, so `focus:` is enough there;
            // a select item never does - Radix marks it highlighted instead - so
            // the row under the pointer was drawn exactly like the rows that were
            // not, which reads as a list that does not respond.
            "relative flex w-full cursor-pointer select-none items-center gap-2 whitespace-nowrap rounded py-1.5 ps-2 pe-8 text-[0.8125rem] outline-none transition-colors duration-fast focus:bg-option-hover data-[highlighted]:bg-option-hover data-[highlighted]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[state=checked]:text-foreground",
            className
        )}
        {...props}
    >
        {/* Icon as a flex sibling so it sits beside the label, never stacked above it. */}
        {icon != null && <span className="flex shrink-0 items-center">{icon}</span>}
        {/* Cut at the menu's edge when it is longer than the menu may grow;
            the rest slides into view while the row is active. */}
        <RadixSelect.ItemText className="min-w-0 truncate">{children}</RadixSelect.ItemText>
        <RadixSelect.ItemIndicator className="absolute end-2 flex items-center">
            <Check className="size-4 text-primary" />
        </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
));
SelectItem.displayName = "SelectItem";

export const SelectSeparator = forwardRef<
    ElementRef<typeof RadixSelect.Separator>,
    ComponentPropsWithoutRef<typeof RadixSelect.Separator>
>(({ className, ...props }, ref) => (
    <RadixSelect.Separator
        ref={ref}
        className={cn(MENU_SEPARATOR, className)}
        {...props}
    />
));
SelectSeparator.displayName = "SelectSeparator";

export interface SelectOption {
    value: string;
    label: ReactNode;
    icon?: ReactNode;
    disabled?: boolean;
}

export interface SelectProps {
    value: string;
    onValueChange: (value: string) => void;
    options: SelectOption[];
    placeholder?: string;
    disabled?: boolean;
    /** Class for the trigger. */
    className?: string;
    /** Class for the dropdown content. */
    contentClassName?: string;
    id?: string;
    name?: string;
    "aria-label"?: string;
    /** Searched by typing however short the list is - for a list of brands,
     *  where the name is what somebody looks for. */
    searchable?: boolean;
}

/** From this many options a list is searched rather than scrolled. */
const SEARCH_FROM = 12;
/** The most rows drawn at once: the rest are reached by typing. */
const DRAWN_ROWS = 200;

/** A `Select` whose list grew: same props, with a search box and a drawn limit. */
function LongSelect({ name, placeholder = "", ...props }: SelectProps) {
    const words = useUiStrings();
    return (
        <>
            <SearchableSelect
                {...props}
                placeholder={placeholder}
                searchPlaceholder={words.selectSearch}
                emptyText={words.selectEmpty}
                limit={DRAWN_ROWS}
                moreText={words.selectMore}
            />
            {name ? <input type="hidden" name={name} value={props.value} /> : null}
        </>
    );
}

/**
 * Ergonomic Select: pass a flat `options` list and get a fully styled dropdown.
 * The selected option's icon is mirrored in the trigger so the closed state reads
 * the same as the open one. A list that can grow is safe here: from `SEARCH_FROM`
 * options it searches, on every screen, with nothing to change at the call site.
 */
export function Select(props: SelectProps) {
    if (props.searchable || props.options.length >= SEARCH_FROM) return <LongSelect {...props} />;
    return <ShortSelect {...props} />;
}

function ShortSelect({
    value,
    onValueChange,
    options,
    placeholder,
    disabled,
    className,
    contentClassName,
    id,
    name,
    "aria-label": ariaLabel
}: SelectProps) {
    const selected = options.find((option) => option.value === value);
    // "" with no option worth "" is nothing chosen, which Radix draws as the
    // placeholder only when it is handed "" itself. Translated to the sentinel,
    // it read as a chosen option that does not exist and drew a blank trigger.
    const nothing = value === "" && !options.some((option) => option.value === "");

    return (
        <RadixSelect.Root
            value={nothing ? "" : toRadixValue(value)}
            onValueChange={(next) => onValueChange(fromRadixValue(next))}
            disabled={disabled}
            name={name}
        >
            <SelectTrigger id={id} aria-label={ariaLabel} className={className}>
                <RadixSelect.Value placeholder={placeholder}>
                    {selected && (
                        <>
                            {selected.icon}
                            {/* A long label is cut to the trigger's width; the whole of it
                                is still there on hover. */}
                            <span
                                className="truncate"
                                title={
                                    typeof selected.label === "string" ? selected.label : undefined
                                }
                            >
                                {selected.label}
                            </span>
                        </>
                    )}
                </RadixSelect.Value>
            </SelectTrigger>
            <SelectContent className={contentClassName}>
                {options.map((option) => (
                    <SelectItem
                        key={option.value}
                        value={toRadixValue(option.value)}
                        disabled={option.disabled}
                        icon={option.icon}
                    >
                        {option.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </RadixSelect.Root>
    );
}

/**
 * What an option worth "" is called on the way through Radix, which throws on an
 * empty item value - it reserves that string for clearing the selection.
 *
 * "Any type", "Not set", "On demand only": a list of things plus the absence of one
 * is an ordinary shape, and the absence is honestly written as "". Radix's rule is
 * about its own internals, so it is answered here rather than by every screen
 * inventing a sentinel and translating it back at each end - which was the standing
 * instruction, and which eight call sites did not follow, each of them taking down
 * its page the moment the option list included the empty entry.
 *
 * A value nothing in the app would ever hold, so it can never collide with a real
 * one; it exists between this component and Radix and is translated at both edges,
 * so `value` and `onValueChange` still speak in "".
 */
const EMPTY = "__polaris_empty__";

/** "" as Radix will accept it. Every other value passes through untouched. */
export function toRadixValue(value: string): string {
    return value === "" ? EMPTY : value;
}

/** The caller's own value, back out of what Radix reports. */
export function fromRadixValue(value: string): string {
    return value === EMPTY ? "" : value;
}
