"use client";

/**
 * What a tab or a session row says about itself when the pointer rests on it.
 * It is read, never used: it takes no pointer and no focus, and a touch screen
 * has the row's own menu instead.
 */

import * as ui from "@polaris/ui";
import {
    forwardRef,
    useEffect,
    useRef,
    useState,
    type HTMLAttributes,
    type PointerEvent,
    type ReactNode
} from "react";

const REST_MS = 600;

export interface HoverLine {
    readonly icon?: ReactNode;
    readonly text: string;
    /** Paths and branches read better in the code font. */
    readonly code?: boolean;
}

export interface HoverDetails {
    readonly title: string;
    readonly lines: readonly HoverLine[];
}

export const HoverInfo = forwardRef<
    HTMLDivElement,
    HTMLAttributes<HTMLDivElement> & { info: HoverDetails | null; side?: "bottom" | "right" }
>(({ info, side = "bottom", children, onPointerEnter, onPointerLeave, ...props }, ref) => {
    const [open, setOpen] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const hide = () => {
        clearTimeout(timer.current);
        setOpen(false);
    };
    useEffect(() => () => clearTimeout(timer.current), []);
    return (
        <ui.Popover open={open && info !== null}>
            <ui.PopoverAnchor asChild>
                <div
                    {...props}
                    ref={ref}
                    onPointerEnter={(event: PointerEvent<HTMLDivElement>) => {
                        onPointerEnter?.(event);
                        if (event.pointerType !== "mouse" || event.buttons !== 0) return;
                        clearTimeout(timer.current);
                        timer.current = setTimeout(() => setOpen(true), REST_MS);
                    }}
                    onPointerLeave={(event) => {
                        onPointerLeave?.(event);
                        hide();
                    }}
                    // A press, a drag or a menu: the card gets out of the way.
                    onPointerDownCapture={hide}
                    onContextMenuCapture={hide}
                >
                    {children}
                </div>
            </ui.PopoverAnchor>
            {open && info ? (
                <ui.PopoverContent
                    side={side}
                    align="start"
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    className="pointer-events-none w-auto min-w-52 max-w-80 space-y-1.5 p-2.5 shadow-lg"
                >
                    <p className="break-words text-[0.8125rem] font-medium">{info.title}</p>
                    {info.lines.map((line, index) => (
                        <p
                            key={index}
                            className="flex min-w-0 items-start gap-1.5 text-[0.6875rem] text-muted-foreground"
                        >
                            {line.icon ? (
                                <span className="mt-px flex size-3 shrink-0 items-center justify-center [&_svg]:size-3">
                                    {line.icon}
                                </span>
                            ) : null}
                            <span className={ui.cn("min-w-0 break-all", line.code && "font-mono")}>
                                {line.text}
                            </span>
                        </p>
                    ))}
                </ui.PopoverContent>
            ) : null}
        </ui.Popover>
    );
});
HoverInfo.displayName = "HoverInfo";
