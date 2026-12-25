"use client";

/**
 * An item's own icon as the handle it is reordered by.
 *
 * The icon turns into a grip only while the pointer is on it, so a list carries
 * no column of handles. The same button is the keyboard's way (arrow keys) and a
 * finger's (press and hold, then drag), which HTML drag and drop has neither of.
 *
 * Every item that can be dropped on names itself with `reorderItem(group, id)`.
 */

import { cn } from "../lib/cn";
import { GripVertical } from "lucide-react";
import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";

/** How long a finger holds still before the drag starts. */
const HOLD_MS = 400;
/** How far a pointer travels before a press is a drag, in pixels. */
const SLOP = 4;
/** How close to the top or bottom edge a drag scrolls the page. */
const EDGE = 64;

/** What an item that takes part in a reorder carries. */
export function reorderItem(group: string, id: string) {
    return { "data-reorder-group": group, "data-reorder-id": id };
}

/** How that item looks while it is dragged, and while something is over it. */
export const REORDER_ITEM_CLASS =
    "data-[reorder-source]:opacity-40 data-[reorder-over]:ring-2 data-[reorder-over]:ring-primary";

interface Press {
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    readonly touch: boolean;
    active: boolean;
    over: HTMLElement | null;
    timer?: ReturnType<typeof setTimeout>;
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
    for (let node = element.parentElement; node; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowY;
        if (/(auto|scroll)/.test(overflow) && node.scrollHeight > node.clientHeight) return node;
    }
    return null;
}

export function ReorderHandle({
    group,
    id,
    label,
    onMove,
    onDrop,
    onActivate,
    className,
    children
}: {
    group: string;
    id: string;
    /** What it is and how it is moved, for the tooltip and a screen reader. */
    label: string;
    /** One step earlier (-1) or later (1), from the arrow keys. */
    onMove: (delta: -1 | 1) => void;
    /** Dropped onto another item of the same group. */
    onDrop: (targetId: string) => void;
    /** A press that did not drag, for an icon that also opened something. */
    onActivate?: () => void;
    className?: string;
    /** The icon it stands in for. */
    children: ReactNode;
}) {
    const button = useRef<HTMLButtonElement>(null);
    const press = useRef<Press | null>(null);
    /** Set when a drag ends, so the click that follows it does nothing. */
    const dragged = useRef(false);

    const item = () => button.current?.closest<HTMLElement>("[data-reorder-id]") ?? null;

    const finish = (drop: boolean) => {
        const held = press.current;
        if (!held) return;
        press.current = null;
        clearTimeout(held.timer);
        item()?.removeAttribute("data-reorder-source");
        held.over?.removeAttribute("data-reorder-over");
        if (!held.active) return;
        dragged.current = true;
        const target = held.over?.dataset.reorderId;
        if (drop && target) onDrop(target);
    };

    const start = () => {
        const held = press.current;
        if (!held) return;
        held.active = true;
        item()?.setAttribute("data-reorder-source", "");
    };

    // Escape gives up a drag; an unmounted handle leaves nothing marked.
    const giveUp = useRef(finish);
    giveUp.current = finish;
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || !press.current?.active) return;
            event.preventDefault();
            giveUp.current(false);
        };
        window.addEventListener("keydown", key, true);
        return () => {
            window.removeEventListener("keydown", key, true);
            giveUp.current(false);
        };
    }, []);

    const down = (event: PointerEvent<HTMLButtonElement>) => {
        // The card around it has its own press gestures; this one is the handle's.
        event.stopPropagation();
        dragged.current = false;
        if (event.button !== 0) return;
        const touch = event.pointerType === "touch";
        press.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            touch,
            active: false,
            over: null
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
        if (touch) press.current.timer = setTimeout(start, HOLD_MS);
    };

    const move = (event: PointerEvent<HTMLButtonElement>) => {
        const held = press.current;
        if (!held || held.pointerId !== event.pointerId) return;
        if (!held.active) {
            const far = Math.hypot(event.clientX - held.x, event.clientY - held.y);
            if (held.touch) {
                if (far > SLOP * 3) finish(false);
                return;
            }
            if (far <= SLOP) return;
            start();
        }
        const under = document
            .elementFromPoint(event.clientX, event.clientY)
            ?.closest<HTMLElement>("[data-reorder-id]");
        const over =
            under && under.dataset.reorderGroup === group && under.dataset.reorderId !== id
                ? under
                : null;
        if (over !== held.over) {
            held.over?.removeAttribute("data-reorder-over");
            over?.setAttribute("data-reorder-over", "");
            held.over = over;
        }
        const step =
            event.clientY < EDGE ? -16 : event.clientY > window.innerHeight - EDGE ? 16 : 0;
        if (step !== 0 && button.current) {
            const scroller = scrollerOf(button.current);
            if (scroller) scroller.scrollBy(0, step);
            else window.scrollBy(0, step);
        }
    };

    return (
        <button
            ref={button}
            type="button"
            title={label}
            aria-label={label}
            className={cn(
                "group/reorder relative grid shrink-0 cursor-grab touch-none select-none place-items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
                className
            )}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={() => finish(true)}
            onPointerCancel={() => finish(false)}
            onContextMenu={(event) => {
                // A long press asks for the context menu; here it starts a drag.
                if (!press.current?.touch) return;
                event.preventDefault();
                event.stopPropagation();
            }}
            onClick={(event) => {
                event.stopPropagation();
                if (dragged.current) {
                    dragged.current = false;
                    return;
                }
                onActivate?.();
            }}
            onKeyDown={(event) => {
                const delta =
                    event.key === "ArrowUp" || event.key === "ArrowLeft"
                        ? -1
                        : event.key === "ArrowDown" || event.key === "ArrowRight"
                          ? 1
                          : 0;
                if (delta === 0) return;
                event.preventDefault();
                event.stopPropagation();
                onMove(delta);
                // Moving the item can drop focus; it stays on what was moved.
                requestAnimationFrame(() => button.current?.focus());
            }}
        >
            <span
                aria-hidden="true"
                className="pointer-events-none grid place-items-center group-hover/reorder:invisible group-focus-visible/reorder:invisible"
            >
                {children}
            </span>
            <GripVertical
                aria-hidden="true"
                className="pointer-events-none invisible absolute size-4 group-hover/reorder:visible group-focus-visible/reorder:visible"
            />
        </button>
    );
}
