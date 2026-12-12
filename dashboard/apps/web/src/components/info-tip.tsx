"use client";

/**
 * A small "i" next to a label that explains it, on the design system's popover:
 * portaled above dialogs, flipping and shifting to stay on screen.
 *
 * Reachable every way a person points: a mouse resting on it, a keyboard focusing
 * it, and a tap (which toggles it, since a touch screen has no hover). Focus stays
 * on the icon while it shows, so tabbing on keeps moving through the form, and
 * Escape or leaving it closes it.
 */

import { Info } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn, Popover, PopoverContent, PopoverTrigger, settingType } from "@polaris/ui";

/** How long the pointer may be away from the icon and its text before it closes. */
const CLOSE_DELAY_MS = 120;

export function InfoTip({
    label,
    text,
    className
}: {
    label: string;
    text: string;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    // Ties the text to the icon, so a screen reader announces it with the label, not only "What X means".
    const textId = useId();
    const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
    // A tap fires a pointer enter and a click in a row; the click must not undo the enter.
    const openedByPointer = useRef(false);

    function cancelClose() {
        if (closing.current) clearTimeout(closing.current);
        closing.current = null;
    }
    function closeSoon() {
        cancelClose();
        closing.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={label}
                    aria-describedby={open ? textId : undefined}
                    className={cn(
                        // The icon stays small; the invisible inset grows the tap target to about 44px.
                        "relative inline-flex size-5 shrink-0 items-center justify-center rounded-full text-foreground-subtle hover:text-foreground after:absolute after:-inset-3 after:content-['']",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        className
                    )}
                    onPointerEnter={(event) => {
                        if (event.pointerType !== "mouse") return;
                        cancelClose();
                        openedByPointer.current = true;
                        setOpen(true);
                    }}
                    onPointerLeave={(event) => {
                        if (event.pointerType !== "mouse") return;
                        openedByPointer.current = false;
                        closeSoon();
                    }}
                    onFocus={(event) => {
                        if (event.currentTarget.matches(":focus-visible")) setOpen(true);
                    }}
                    onBlur={() => setOpen(false)}
                    onClick={(event) => {
                        // Inside a card that is itself a choice, explaining a line is not choosing it.
                        event.stopPropagation();
                        event.preventDefault();
                        if (openedByPointer.current) {
                            openedByPointer.current = false;
                            setOpen(true);
                            return;
                        }
                        setOpen((shown) => !shown);
                    }}
                >
                    <Info className="size-3.5" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent
                side="top"
                id={textId}
                role="tooltip"
                className={cn(settingType.small, "w-[min(18rem,calc(100vw-1rem))] p-2.5")}
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
                onPointerEnter={cancelClose}
                onPointerLeave={closeSoon}
            >
                {text}
            </PopoverContent>
        </Popover>
    );
}
