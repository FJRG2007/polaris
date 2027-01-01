"use client";

/**
 * Right-click context menu built on Radix. Mirrors the dropdown-menu styling so
 * row actions look the same whether reached by a trigger button or a right-click.
 * The file browser uses it for per-entry actions (open, rename, share, delete).
 */

import { cn } from "../lib/cn";
import { MENU_SEPARATOR } from "../lib/menu-separator";
import { FLOATING_MOTION, POINTER_MENU_MOTION } from "../lib/motion";
import { ChevronRight } from "lucide-react";
import { useSettledHover } from "../lib/menu-hover";
import * as fit from "../lib/submenu-fit";
import { useKeyNames } from "../lib/key-names";
import { applePlatform, formatShortcut } from "../lib/shortcut";
import { ignoreOpeningPress } from "../lib/menu-press";
import { ignorePointerWhileClosing } from "../lib/menu-focus";
import { keepSearchFocus, redirectMenuFocus, tabThroughMenu } from "../lib/menu-search-focus";
import * as RadixMenu from "@radix-ui/react-context-menu";
import { MENU_GUTTER } from "./dropdown-menu";
import { useReopenElsewhere } from "../lib/menu-reopen";
import {
    forwardRef,
    useMemo,
    useState,
    useSyncExternalStore,
    type ComponentPropsWithoutRef,
    type ElementRef,
    type ReactNode
} from "react";
import { MenuSurfaceProvider, useMenuSurface } from "../lib/menu-surface";
import { useMenuExtrasSource } from "../lib/menu-extras";
import { clearOfWindowControls } from "../shell/window-controls";
import { useOverflowMarquee } from "../lib/overflow-marquee";

export const ContextMenu = RadixMenu.Root;
export const ContextMenuTrigger = RadixMenu.Trigger;
export const ContextMenuGroup = RadixMenu.Group;

/**
 * A submenu that is built once and then kept.
 *
 * A menu drops a submenu's contents the instant the pointer leaves it, so
 * stepping along a row of them - status, then priority, then people - builds
 * each list from scratch every single time, including on the way back to one
 * that was open a second ago. On a list of any size that reads as the menu
 * stopping to load something, when there was nothing to load.
 *
 * So the first time one opens it stays mounted and is hidden while closed:
 * coming back to it is a class change rather than a rebuild. It lasts as long as
 * the menu is open, which is the span somebody is moving between the options.
 */
export function ContextMenuSub({
    open: controlled,
    defaultOpen = false,
    onOpenChange,
    ...props
}: ComponentPropsWithoutRef<typeof RadixMenu.Sub>) {
    // Held here rather than inside Radix, so a press outside an overlapping
    // submenu can shut it - see `submenu-fit`.
    const [own, setOwn] = useState(defaultOpen);
    const open = controlled ?? own;
    const [kept, setKept] = useState(defaultOpen);
    // Published rather than kept to this file: something drawn inside a submenu
    // that is hidden instead of unmounted has no other way of telling that it
    // is back on screen - see `menu-surface`.
    const surface = useMemo(() => ({ open, kept }), [open, kept]);
    // Over its menu in a window too narrow for either side - see `submenu-fit`.
    const change = (next: boolean) => {
        measure(next);
        setOwn(next);
        // Kept only once it has actually been opened, so a menu nobody steps
        // into still costs nothing to put on screen.
        if (next) setKept(true);
        onOpenChange?.(next);
    };
    const { state, measure } = fit.useSubmenuFitRoot(MENU_GUTTER, 11, () => change(false));
    return (
        <MenuSurfaceProvider value={surface}>
            <fit.SubmenuFitProvider value={state}>
                <RadixMenu.Sub {...props} open={open} onOpenChange={change} />
            </fit.SubmenuFitProvider>
        </MenuSurfaceProvider>
    );
}

export const ContextMenuContent = forwardRef<
    ElementRef<typeof RadixMenu.Content>,
    /** `side` and `align` default to beside the pointer (right, start), which
     *  is what a mouse wants. On a phone, where a held finger can be anywhere
     *  across the screen, `side="bottom" align="center"` lets a wide menu use
     *  the whole width instead of only what lies to one side of the finger. */
    ComponentPropsWithoutRef<typeof RadixMenu.Content> & {
        side?: "top" | "right" | "bottom" | "left";
        align?: "start" | "center" | "end";
    }
>(({ className, onFocus, onKeyDown, collisionPadding = MENU_GUTTER, children, ...props }, ref) => {
    // The surface itself, in state rather than in a ref, and that is
    // load-bearing: this component sits in the tree whether or not its menu is
    // open - Radix gates on the open state inside the portal below - so a ref
    // would have handed the watch a value that never changes and left it running
    // for the life of the page, on every menu in the application. A node arrives
    // when Radix mounts the content and goes back to null when it unmounts, so
    // the watch is on exactly while a menu is on screen. See
    // `useReopenElsewhere`, which is what makes a second right-click open the
    // menu where the pointer now is instead of doing nothing at all.
    const [surface, setSurface] = useState<HTMLDivElement | null>(null);
    useReopenElsewhere(surface);
    useOverflowMarquee();

    return (
        <RadixMenu.Portal>
            <RadixMenu.Content
                ref={mergeRefs(ref, setSurface)}
                // Same bounds as the dropdown's - see `DropdownMenuContent`.
                collisionPadding={clearOfWindowControls(collisionPadding)}
                className={cn(
                    "z-50 max-h-[--radix-context-menu-content-available-height] min-w-[min(11rem,calc(100vw-2rem))] max-w-[--radix-context-menu-content-available-width] overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border border-border-strong bg-elevated p-1 text-foreground shadow-popover",
                    POINTER_MENU_MOTION,
                    className
                )}
                {...props}
                // A menu with a field at the top of it hands that field the focus
                // the surface was given - see `redirectMenuFocus`. On the
                // surface's own focus rather than on the way open, because the
                // menu focuses itself and this has to be the answer to that
                // rather than a race with it.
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
            >
                {children}
                <ContextMenuExtras />
            </RadixMenu.Content>
        </RadixMenu.Portal>
    );
});
ContextMenuContent.displayName = "ContextMenuContent";

/**
 * What the application adds to every right-click menu - see `menu-extras`.
 * Asked once, on mount, which is the menu opening: the content is only mounted
 * while it is open.
 */
function ContextMenuExtras() {
    const source = useMenuExtrasSource();
    const [extras] = useState(() => source?.() ?? []);
    if (extras.length === 0) return null;
    return (
        <>
            <ContextMenuSeparator />
            {extras.map((extra) => (
                <ContextMenuItem key={extra.id} onSelect={extra.onSelect}>
                    {extra.icon}
                    <span className="min-w-0 truncate">{extra.label}</span>
                </ContextMenuItem>
            ))}
        </>
    );
}

/**
 * Two refs on one node.
 *
 * The caller's, which a screen may be using to measure or focus the menu, and
 * this file's, which tells a right-click on the menu from a right-click on the
 * page behind it. Dropping either one is silent, so neither is dropped.
 */
function mergeRefs<T>(
    ...refs: (((value: T | null) => void) | { current: T | null } | null | undefined)[]
): (value: T | null) => void {
    return (value) => {
        for (const ref of refs) {
            if (typeof ref === "function") ref(value);
            else if (ref) ref.current = value;
        }
    };
}

/**
 * The keys that do the same thing as the option beside them.
 *
 * Written out because a shortcut nobody is told about is a shortcut nobody uses,
 * and drawn here rather than by each menu because it was already being written by
 * hand in several - and elsewhere it had been squeezed into the label itself
 * ("Rename (F2)"), which reads as part of the name of the thing rather than as a
 * key to press.
 *
 * Give it `keys` rather than text wherever a modifier is involved: `Mod+C` is
 * printed as `Ctrl+C` on a PC and as `⌘C` on a Mac, and a hint hard-coded as one
 * of those is wrong on half the machines that read it - which is worse than no
 * hint, because somebody tries it. Plain children stay for the keys that are the
 * same everywhere, `F2` and the like.
 *
 * `ml-auto` on purpose: the keys sit against the right-hand edge whatever the
 * label does, so a column of them lines up.
 */
export function MenuShortcut({
    keys,
    children,
    className
}: {
    /** Platform-neutral, as in `Mod+Shift+K`. */
    keys?: string;
    children?: ReactNode;
    className?: string;
}) {
    // The server renders the PC form and this corrects it on the machine that is
    // actually reading, which is the whole of why it is not read during render.
    const apple = useSyncExternalStore(subscribeNothing, applePlatform, () => false);
    const names = useKeyNames();
    return (
        <span className={cn("ms-auto ps-6 text-[0.6875rem] text-foreground-subtle", className)}>
            {keys ? formatShortcut(keys, apple, names) : children}
        </span>
    );
}

/** The platform does not change while the page is open, so there is nothing to
 *  subscribe to - only a snapshot that differs between the server and here. */
function subscribeNothing(): () => void {
    return () => {};
}

export const ContextMenuItem = forwardRef<
    ElementRef<typeof RadixMenu.Item>,
    ComponentPropsWithoutRef<typeof RadixMenu.Item> & { variant?: "default" | "danger" }
>(({ className, variant = "default", onPointerLeave, ...props }, ref) => (
    <RadixMenu.Item
        ref={ref}
        className={cn(
            "relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-[0.8125rem] outline-none [&_svg:not([class*=size-])]:size-4 [&_svg]:shrink-0 transition-colors duration-fast focus:bg-option-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
            variant === "danger" && "text-danger focus:bg-danger-soft",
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
ContextMenuItem.displayName = "ContextMenuItem";

export const ContextMenuSubTrigger = forwardRef<
    ElementRef<typeof RadixMenu.SubTrigger>,
    ComponentPropsWithoutRef<typeof RadixMenu.SubTrigger> & { variant?: "default" | "danger" }
>(({ className, children, variant = "default", onClick, onPointerMove, onPointerLeave, ...props }, ref) => {
    const toggle = fit.useOverlapToggle();
    const settled = useSettledHover();
    const measured = fit.useSubmenuTriggerRef(ref);

    return (
        <RadixMenu.SubTrigger
            ref={measured}
            className={cn(
                "relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-[0.8125rem] outline-none [&_svg:not([class*=size-])]:size-4 [&_svg]:shrink-0 transition-colors duration-fast focus:bg-option-hover data-[state=open]:bg-option-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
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
                // Before the menu's own handler, which runs straight after
                // this one and reads the box this answers for.
                unmeasureKeptSubmenu(event.currentTarget);
            }}
        >
            {children}
            <ChevronRight className="ms-auto size-4" />
        </RadixMenu.SubTrigger>
    );
});
ContextMenuSubTrigger.displayName = "ContextMenuSubTrigger";

/**
 * A shut submenu that is only being kept, made to look as absent as it is.
 *
 * When the pointer leaves a submenu trigger, Radix asks that submenu's content
 * for its box, and a box means "the pointer may be heading into it": it draws the
 * corner-cutting grace area towards it, replacing whatever grace area was there.
 * No content means the opposite - it respects the grace of the submenu that IS
 * open and leaves it alone. Radix only expects content to exist while it is
 * open, but a kept one exists all the time, hidden, and answers with a 0x0 box
 * at the corner of the window.
 *
 * So stepping across a kept, shut submenu's trigger on the way into the open one
 * threw the open one's grace away for a useless one, handed focus back to the
 * menu, and closed the submenu under the pointer - and from there every hover
 * near it seemed to do nothing. Reported as "after pointing at one option the
 * menu stops working" on a chat row, where Mute and Notifications sit together.
 *
 * The answer is to report no box for the length of this one event: the shadow
 * is set before Radix's handler runs and taken off in the microtask after it,
 * which is before anything else - positioning included - can measure the node.
 * An open submenu, or one that is not kept, is left alone.
 */
function unmeasureKeptSubmenu(trigger: HTMLElement): void {
    if (trigger.dataset.state === "open") return;
    // Found by the label it points back at: Radix only sets `aria-controls` on
    // the trigger while its submenu is open, which is exactly when this skips.
    const content = trigger.id
        ? Array.from(trigger.ownerDocument.querySelectorAll<HTMLElement>("[aria-labelledby]")).find(
              (node) => node.getAttribute("aria-labelledby") === trigger.id
          )
        : undefined;
    if (!content) return;
    Object.defineProperty(content, "getBoundingClientRect", {
        configurable: true,
        value: () => undefined
    });
    queueMicrotask(() => Reflect.deleteProperty(content, "getBoundingClientRect"));
}

export const ContextMenuSubContent = forwardRef<
    ElementRef<typeof RadixMenu.SubContent>,
    ComponentPropsWithoutRef<typeof RadixMenu.SubContent>
>(({ className, collisionPadding = MENU_GUTTER, onPointerDownOutside, ...props }, ref) => {
    // Kept mounted once it has been opened - see ContextMenuSub. Hidden rather
    // than faded while closed, since there is nothing to animate out of a
    // submenu that is only being stepped past.
    const { kept } = useMenuSurface();
    const offsets = fit.useSubmenuOffsets();
    const dismiss = fit.useOverlapDismiss();
    return (
        <RadixMenu.Portal forceMount={kept || undefined}>
            <RadixMenu.SubContent
                ref={ref}
                {...offsets}
                forceMount={kept || undefined}
                collisionPadding={clearOfWindowControls(collisionPadding)}
                className={cn(
                    "z-50 max-h-[--radix-context-menu-content-available-height] min-w-[min(11rem,calc(100vw-2rem))] max-w-[--radix-context-menu-content-available-width] overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border border-border-strong bg-elevated p-1 text-foreground shadow-popover",
                    FLOATING_MOTION,
                    className,
                    kept && "data-[state=closed]:hidden"
                )}
                {...props}
                onPointerDownOutside={(event) => {
                    onPointerDownOutside?.(event);
                    dismiss(event);
                }}
                // After the spread: the menu must never commit an option on the
                // release of the press that opened it.
                onPointerUpCapture={ignoreOpeningPress}
                // And once it has it, the pointer does not take it back off it -
                // see `keepSearchFocus`.
                onPointerMoveCapture={keepSearchFocus}
            />
        </RadixMenu.Portal>
    );
});
ContextMenuSubContent.displayName = "ContextMenuSubContent";

export function ContextMenuSeparator({ className }: { className?: string }) {
    return <RadixMenu.Separator className={cn(MENU_SEPARATOR, className)} />;
}

/**
 * The heading on a menu, which is usually the name of the thing it is about.
 *
 * Width-capped, and that is the whole of what is interesting here. `truncate`
 * alone does nothing in a menu: the menu is sized to its widest child, so a file
 * called something forty words long made the menu forty words wide - off the
 * side of the window, with the actions somewhere out there with it. The cap is
 * what gives the truncation something to truncate against, and it is in viewport
 * units as well so a narrow phone does not get a menu wider than the phone.
 *
 * Give it a `title` where the text can be long; the ellipsis is only acceptable
 * when the whole name is still readable somehow.
 */
export function ContextMenuLabel({
    className,
    ...props
}: ComponentPropsWithoutRef<typeof RadixMenu.Label>) {
    return (
        <RadixMenu.Label
            className={cn(
                "max-w-[min(18rem,70vw)] truncate px-2 py-1.5 text-xs font-medium text-muted-foreground",
                className
            )}
            {...props}
        />
    );
}
