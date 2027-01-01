"use client";

/**
 * Dragging a tab: along its strip, onto another strip, or over a pane's body,
 * where the middle joins that pane and an edge splits it. Pointer events rather
 * than the browser's drag and drop, which draws its own ghost, snaps back with
 * an animation and loses the pointer over a preview's frame.
 */

import { dropZone, type DropZone } from "@/lib/polar/workbench/layout";
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent
} from "react";

export type TabDrop =
    | { readonly kind: "strip"; readonly group: string; readonly index: number }
    | { readonly kind: "body"; readonly group: string; readonly zone: DropZone }
    /** Between two rows of a sidebar list: a task placed by hand. `ids` is that
     *  list as drawn, and `line` where the gap is on screen. */
    | {
          readonly kind: "list";
          readonly ids: readonly string[];
          readonly target: string;
          readonly after: boolean;
          readonly line: { readonly x: number; readonly y: number; readonly width: number };
      };

export interface TabDrag {
    readonly tabId: string;
    readonly x: number;
    readonly y: number;
    readonly drop: TabDrop | null;
}

/** How far a press moves before it is a drag: a shaky click is still a click. */
const START_PX = 6;

/** What is under the pointer, read from the page: strips and bodies carry
 *  their group, tabs their place. */
function dropAt(root: HTMLElement, x: number, y: number): TabDrop | null {
    for (const strip of root.querySelectorAll<HTMLElement>("[data-tab-strip]")) {
        const box = strip.getBoundingClientRect();
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
        const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab-id]")];
        const before = tabs.findIndex((tab) => {
            const { left, width } = tab.getBoundingClientRect();
            return x < left + width / 2;
        });
        return {
            kind: "strip",
            group: strip.dataset.tabStrip!,
            index: before < 0 ? tabs.length : before
        };
    }
    for (const row of root.querySelectorAll<HTMLElement>("[data-session-id]")) {
        const box = row.getBoundingClientRect();
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
        const list = row.closest<HTMLElement>("[data-session-list]");
        if (!list) return null;
        const after = y > box.top + box.height / 2;
        return {
            kind: "list",
            ids: [...list.querySelectorAll<HTMLElement>("[data-session-id]")].map(
                (each) => each.dataset.sessionId!
            ),
            target: row.dataset.sessionId!,
            after,
            line: { x: box.left, y: after ? box.bottom : box.top, width: box.width }
        };
    }
    for (const body of root.querySelectorAll<HTMLElement>("[data-pane-body]")) {
        const box = body.getBoundingClientRect();
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
        return { kind: "body", group: body.dataset.paneBody!, zone: dropZone(box, { x, y }) };
    }
    return null;
}

export function useTabDrag(
    root: { readonly current: HTMLElement | null },
    onDrop: (tabId: string, drop: TabDrop) => void
): {
    drag: TabDrag | null;
    start: (tabId: string, event: ReactPointerEvent) => void;
    /** True right after a drag, so its release is not also a click. */
    dragged: () => boolean;
} {
    const [drag, setDrag] = useState<TabDrag | null>(null);
    const land = useRef(onDrop);
    land.current = onDrop;
    const stop = useRef<(() => void) | null>(null);
    const ended = useRef(0);
    useEffect(() => () => stop.current?.(), []);

    const start = useCallback(
        (tabId: string, down: ReactPointerEvent) => {
            // A finger scrolls the strip; its long press is the tab's menu.
            if (down.button !== 0 || down.pointerType === "touch") return;
            stop.current?.();
            const from = { x: down.clientX, y: down.clientY };
            let now: TabDrag | null = null;
            const move = (event: PointerEvent) => {
                if (event.pointerId !== down.pointerId) return;
                const { clientX: x, clientY: y } = event;
                if (!now && Math.hypot(x - from.x, y - from.y) < START_PX) return;
                event.preventDefault();
                now = { tabId, x, y, drop: root.current ? dropAt(root.current, x, y) : null };
                setDrag(now);
            };
            const finish = (drop: boolean) => {
                stop.current?.();
                if (!now) return;
                ended.current = Date.now();
                if (drop && now.drop) land.current(tabId, now.drop);
            };
            const up = () => finish(true);
            const cancel = () => finish(false);
            const key = (event: KeyboardEvent) => {
                if (event.key !== "Escape" || !now) return;
                event.preventDefault();
                event.stopPropagation();
                finish(false);
            };
            stop.current = () => {
                stop.current = null;
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
                window.removeEventListener("pointercancel", cancel);
                window.removeEventListener("blur", cancel);
                window.removeEventListener("keydown", key, true);
                setDrag(null);
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", cancel);
            window.addEventListener("blur", cancel);
            window.addEventListener("keydown", key, true);
        },
        [root]
    );

    return { drag, start, dragged: () => Date.now() - ended.current < 50 };
}
