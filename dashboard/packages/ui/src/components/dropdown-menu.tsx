"use client";

/** Dropdown menu built on Radix. Used by the app switcher and row actions. */

import { cn } from "../lib/cn";
import { MENU_SEPARATOR } from "../lib/menu-separator";
import { FLOATING_MOTION } from "../lib/motion";
import { ChevronRight } from "lucide-react";
import { useSettledHover } from "../lib/menu-hover";
import * as fit from "../lib/submenu-fit";
import { ignoreOpeningPress } from "../lib/menu-press";
import { ignorePointerWhileClosing } from "../lib/menu-focus";
import { keepSearchFocus, redirectMenuFocus, tabThroughMenu } from "../lib/menu-search-focus";
import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { forwardRef, useState, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { clearOfWindowControls } from "../shell/window-controls";
import { useOverflowMarquee } from "../lib/overflow-marquee";
import { MENU_TRIGGER_ATTR } from "../lib/row-context-menu";

/** How far a menu keeps from the edge of the screen, in px - the page's own
 *  gutter on a phone. */
export const MENU_GUTTER = 16;

export const DropdownMenu = RadixMenu.Root;
/** The menu's button, marked so a right-click on its row opens it too (`lib/row-context-menu`). */
export const DropdownMenuTrigger = forwardRef<
    ElementRef<typeof RadixMenu.Trigger>,
    ComponentPropsWithoutRef<typeof RadixMenu.Trigger>
>((props, ref) => <RadixMenu.Trigger ref={ref} {...{ [MENU_TRIGGER_ATTR]: "" }} {...props} />);
DropdownMenuTrigger.displayName = "DropdownMenuTrigger";
export const DropdownMenuGroup = RadixMenu.Group;
export const DropdownMenuSeparatorRoot = RadixMenu.Separator;

export const DropdownMenuContent = forwardRef<
    ElementRef<typeof RadixMenu.Content>,
    ComponentPropsWithoutRef<typeof RadixMenu.Content> & {
        /** Where the menu is portalled: the page by default. An element shown
         *  full screen hides everything outside it, so a menu opened inside
         *  one has to be portalled into it to be seen. */
        container?: HTMLElement | null;
    }
>(
    (
        {
            className,
            sideOffset = 6,
            collisionPadding = MENU_GUTTER,
            onFocus,
            onKeyDown,
            container,
            ...props
        },
        ref
    ) => {
        useOverflowMarquee();
        return (
            <RadixMenu.Portal container={container ?? undefined}>
                <RadixMenu.Content
                    ref={ref}
                    sideOffset={sideOffset}
                    // Kept off the screen's edge, and never taller or wider than what is
                    // left of it: the app switcher lists every app with a line of
                    // description under each, which is taller than a phone, and a surface
                    // that clipped its overflow left the bottom half of it unreachable.
                    collisionPadding={clearOfWindowControls(collisionPadding)}
                    className={cn(
                        "z-50 max-h-[--radix-dropdown-menu-content-available-height] min-w-[min(12rem,calc(100vw-2rem))] max-w-[--radix-dropdown-menu-content-available-width] overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border border-border-strong bg-elevated p-1 text-foreground shadow-popover",
                        FLOATING_MOTION,
                        className
                    )}
                    {...props}
                    // A menu with a field at the top of it hands that field the focus
                    // the surface was given - see `redirectMenuFocus`. On the surface's
                    // own focus rather than on the way open, because the menu focuses
                    // itself and this has to be the answer to that rather than a race
                    // with it.
                    onFocus={(event) => {
                        onFocus?.(event);
                        redirectMenuFocus(event);
                    }}
                    // Tab walks the options instead of being refused - see `tabThroughMenu`.
                    onKeyDown={(event) => {
                        onKeyDown?.(event);
                        tabThroughMenu(event);
                    }}
                    // After the spread: the menu must never commit an option on the
                    // release of the press that opened it.
                    onPointerUpCapture={ignoreOpeningPress}
                    // And once it has it, the pointer does not take it back off it -
                    // see `keepSearchFocus`. Nor does a menu that is fading out take
                    // it from wherever its option sent it - see
                    // `ignorePointerWhileClosing`.
                    onPointerMoveCapture={(event) => {
                        ignorePointerWhileClosing(event);
                        keepSearchFocus(event);
                    }}
                />
            </RadixMenu.Portal>
        );
    }
);
DropdownMenuContent.displayName = "DropdownMenuContent";

/**
 * One option.
 *
 * `variant="danger"` is how an option that destroys something is drawn, and it
 * is the same red in the context menu, so the item that deletes a thing looks
 * the same whether it was reached by a right-click or by a trigger button. It
 * belongs to the primitive rather than to each caller's `className`: a color
 * every screen restates is a color that ends up slightly different on half of
 * them, and this one is a warning.
 */
export const DropdownMenuItem = forwardRef<
    ElementRef<typeof RadixMenu.Item>,
    ComponentPropsWithoutRef<typeof RadixMenu.Item> & {
        disabled?: boolean;
        variant?: "default" | "danger";
    }
>(({ className, variant = "default", onPointerLeave, ...props }, ref) => (
    <RadixMenu.Item
        ref={ref}
        className={cn(
            "relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-[0.8125rem] outline-none [&_svg:not([class*=size-])]:size-4 [&_svg]:shrink-0 transition-colors duration-fast focus:bg-option-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
            variant === "danger" && "text-danger focus:bg-danger-soft focus:text-danger",
            className
        )}
        {...props}
        // A pointer leaving an option focuses the menu itself, which in a menu
        // that is fading out takes the focus back from where the option sent
        // it - see `ignorePointerWhileClosing`.
        onPointerLeave={(event) => {
            onPointerLeave?.(event);
            ignorePointerWhileClosing(event);
        }}
    />
));
DropdownMenuItem.displayName = "DropdownMenuItem";

/**
 * A submenu. Opens beside its menu, or over it in a window too narrow for
 * either side - see `submenu-fit`.
 */
export function DropdownMenuSub({
    open: controlled,
    defaultOpen = false,
    onOpenChange,
    ...props
}: ComponentPropsWithoutRef<typeof RadixMenu.Sub>) {
    // Held here rather than inside Radix, so a press outside an overlapping
    // submenu can shut it - see `submenu-fit`.
    const [own, setOwn] = useState(defaultOpen);
    const change = (next: boolean) => {
        measure(next);
        setOwn(next);
        onOpenChange?.(next);
    };
    const { state, measure } = fit.useSubmenuFitRoot(MENU_GUTTER, undefined, () => change(false));
    return (
        <fit.SubmenuFitProvider value={state}>
            <RadixMenu.Sub {...props} open={controlled ?? own} onOpenChange={change} />
        </fit.SubmenuFitProvider>
    );
}

/** A submenu's trigger. Same shape and same nudge as the right-click menu's:
 *  they are the same submenus reached two ways. */
export const DropdownMenuSubTrigger = forwardRef<
    ElementRef<typeof RadixMenu.SubTrigger>,
    ComponentPropsWithoutRef<typeof RadixMenu.SubTrigger> & { variant?: "default" | "danger" }
>(
    (
        {
            className,
            children,
            variant = "default",
            onClick,
            onPointerMove,
            onPointerLeave,
            ...props
        },
        ref
    ) => {
        const toggle = fit.useOverlapToggle();
        const settled = useSettledHover();
        const measured = fit.useSubmenuTriggerRef(ref);
        return (
            <RadixMenu.SubTrigger
                ref={measured}
                className={cn(
                    "relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-[0.8125rem] outline-none [&_svg:not([class*=size-])]:size-4 [&_svg]:shrink-0 transition-colors duration-fast focus:bg-option-hover data-[state=open]:bg-option-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50", // enigma:allow-arbitrary-text-size - the app-wide 13px menu row size, shared by every menu
                    // A submenu whose options all do the same heavy thing is that
                    // thing, and the trigger is the only part of it anybody reads
                    // before deciding. Same red as an item, for the same reason.
                    variant === "danger" &&
                        "text-danger focus:bg-danger-soft data-[state=open]:bg-danger-soft",
                    className
                )}
                {...props}
                // After the spread, so nothing a caller passes loses the nudge.
                onClick={(event) => {
                    onClick?.(event);
                    if (!event.defaultPrevented) toggle(event);
                }}
                onPointerMove={(event) => {
                    onPointerMove?.(event);
                    settled.onPointerMove(event);
                }}
                onPointerLeave={(event) => {
                    onPointerLeave?.(event);
                    ignorePointerWhileClosing(event);
                    settled.onPointerLeave();
                }}
            >
                {children}
                <ChevronRight className="ms-auto size-4" />
            </RadixMenu.SubTrigger>
        );
    }
);
DropdownMenuSubTrigger.displayName = "DropdownMenuSubTrigger";

/** Radix's submenu content, laid over its menu when it cannot fit beside it. */
const FittedSubContent = forwardRef<
    ElementRef<typeof RadixMenu.SubContent>,
    ComponentPropsWithoutRef<typeof RadixMenu.SubContent>
>(({ onPointerDownOutside, ...props }, ref) => {
    const dismiss = fit.useOverlapDismiss();
    return (
        <RadixMenu.SubContent
            ref={ref}
            {...fit.useSubmenuOffsets()}
            {...props}
            onPointerDownOutside={(event) => {
                onPointerDownOutside?.(event);
                dismiss(event);
            }}
        />
    );
});
FittedSubContent.displayName = "FittedSubContent";

export const DropdownMenuSubContent = forwardRef<
    ElementRef<typeof RadixMenu.SubContent>,
    ComponentPropsWithoutRef<typeof RadixMenu.SubContent>
>(({ className, collisionPadding = MENU_GUTTER, ...props }, ref) => (
    <RadixMenu.Portal>
        <FittedSubContent
            ref={ref}
            collisionPadding={clearOfWindowControls(collisionPadding)}
            className={cn(
                "z-50 max-h-[--radix-dropdown-menu-content-available-height] min-w-[min(12rem,calc(100vw-2rem))] max-w-[--radix-dropdown-menu-content-available-width] overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border border-border-strong bg-elevated p-1 text-foreground shadow-popover",
                FLOATING_MOTION,
                className
            )}
            {...props}
            // After the spread: the menu must never commit an option on the
            // release of the press that opened it.
            onPointerUpCapture={ignoreOpeningPress}
            // And once it has it, the pointer does not take it back off it -
            // see `keepSearchFocus`.
            onPointerMoveCapture={keepSearchFocus}
        />
    </RadixMenu.Portal>
));
DropdownMenuSubContent.displayName = "DropdownMenuSubContent";

export function DropdownMenuSeparator({ className }: { className?: string }) {
    return <RadixMenu.Separator className={cn(MENU_SEPARATOR, className)} />;
}

export function DropdownMenuLabel({
    className,
    ...props
}: ComponentPropsWithoutRef<typeof RadixMenu.Label>) {
    return (
        <RadixMenu.Label
            className={cn(
                "px-2 py-1 text-[0.6875rem] font-medium uppercase tracking-wider text-foreground-subtle",
                className
            )}
            {...props}
        />
    );
}
