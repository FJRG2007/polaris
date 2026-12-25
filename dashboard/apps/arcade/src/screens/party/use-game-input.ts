"use client";

/**
 * Keyboard and gamepad play for every party screen: directions move the focus
 * between what can be pressed, confirm presses it and back presses the screen's
 * `data-back` control. A game is then playable with any of them without reading
 * input itself.
 */

import * as input from "../../lib/party/input";
import { useEffect, type RefObject } from "react";

/** A held direction moves again after this long, then this often. */
const FIRST_REPEAT_MS = 400;
const REPEAT_MS = 150;

const PRESSABLE =
    'button:not([disabled]), a[href], input:not([disabled]), select, textarea, [role="switch"]';

function run(root: HTMLElement, action: input.InputAction) {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
    const scope = dialog ?? root;
    const focused = document.activeElement as HTMLElement | null;
    if (action === "confirm") {
        if (focused && scope.contains(focused)) focused.click();
        return;
    }
    if (action === "back") {
        if (dialog)
            focused?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        else root.querySelector<HTMLElement>("[data-back]")?.click();
        return;
    }
    const items = [...scope.querySelectorAll<HTMLElement>(PRESSABLE)].filter(
        (item) => item.getClientRects().length > 0
    );
    const from = focused ? items.indexOf(focused) : -1;
    const boxes = items.map((item) => {
        const box = item.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    const to = from < 0 ? 0 : input.nextBox(boxes, from, action);
    if (to !== null) items[to]?.focus();
}

export function useGameInput(
    root: RefObject<HTMLElement | null>,
    mapping: input.InputMapping = input.DEFAULT_MAPPING
) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const action = mapping.keys[event.key];
            const target = event.target as HTMLElement | null;
            if (!action || !root.current || event.defaultPrevented) return;
            // A field, a list or a dialog keeps its own keys
            if (target?.closest('input, textarea, select, [role="dialog"], [role="radiogroup"]'))
                return;
            event.preventDefault();
            run(root.current, action);
        };
        window.addEventListener("keydown", onKey);

        let frame = 0;
        const held = new Map<string, number>();
        const poll = (now: number) => {
            const pads = [...(navigator.getGamepads?.() ?? [])].filter((pad) => pad !== null);
            const live = new Set<string>();
            for (const pad of pads) {
                for (const action of input.padActions(pad, mapping)) {
                    const key = `${pad.index}:${action}`;
                    live.add(key);
                    const due = held.get(key);
                    if (due !== undefined && now < due) continue;
                    const moving = action !== "confirm" && action !== "back";
                    // A held button presses once; a held direction keeps moving
                    held.set(
                        key,
                        moving ? now + (due === undefined ? FIRST_REPEAT_MS : REPEAT_MS) : Infinity
                    );
                    if (root.current) run(root.current, action);
                }
            }
            for (const key of held.keys()) if (!live.has(key)) held.delete(key);
            // Polling stops with the last pad, and starts again on the next one
            frame = pads.length ? requestAnimationFrame(poll) : 0;
        };
        const connect = () => {
            if (!frame) frame = requestAnimationFrame(poll);
        };
        window.addEventListener("gamepadconnected", connect);
        // One already held when the screen mounts fires no event
        connect();
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("gamepadconnected", connect);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [root, mapping]);
}
