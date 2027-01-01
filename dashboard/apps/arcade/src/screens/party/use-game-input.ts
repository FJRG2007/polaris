"use client";

/**
 * Keyboard and gamepad play for every party screen: directions move the focus
 * between what can be pressed, confirm presses it and back presses the screen's
 * `data-back` control. A game is then playable with any of them without reading
 * input itself.
 */

import { playSound } from "../kit/audio";
import * as input from "../../lib/party/input";
import { useEffect, type RefObject } from "react";

/** A held direction moves again after this long, then this often. */
const FIRST_REPEAT_MS = 400;
const REPEAT_MS = 150;

const PRESSABLE =
    'button:not([disabled]), a[href], input:not([disabled]), select, textarea, [role="switch"]';

/** Focuses a control and outlines it. `:focus-visible` does not match focus moved
 *  by script after a mouse click, which would hide where a gamepad is. */
function mark(item: HTMLElement) {
    item.focus();
    item.style.outline = "3px solid hsl(var(--ring))";
    item.style.outlineOffset = "2px";
    const clear = () => {
        item.style.outline = "";
        item.style.outlineOffset = "";
        item.removeEventListener("blur", clear);
        item.removeEventListener("pointerdown", clear);
    };
    item.addEventListener("blur", clear);
    item.addEventListener("pointerdown", clear);
}

const shown = (item: HTMLElement) => item.getClientRects().length > 0;

function run(root: HTMLElement, action: input.InputAction) {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
    const scope = dialog ?? root;
    const focused = document.activeElement as HTMLElement | null;
    // A control that steers with the directions, such as a cue, takes them all;
    // a press it leaves alone goes on as usual
    if (focused?.hasAttribute("data-steer") && scope.contains(focused)) {
        const steer = new CustomEvent("arcade:steer", { detail: action, cancelable: true });
        if (!focused.dispatchEvent(steer)) return;
    }
    if (action === "confirm") {
        if (focused && scope.contains(focused)) focused.click();
        return;
    }
    if (action === "back") {
        if (dialog)
            focused?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        // The last one belongs to the innermost screen
        else [...root.querySelectorAll<HTMLElement>("[data-back]")].filter(shown).at(-1)?.click();
        return;
    }
    const items = [...scope.querySelectorAll<HTMLElement>(PRESSABLE)].filter(shown);
    const from = focused ? items.indexOf(focused) : -1;
    const boxes = items.map((item) => {
        const box = item.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    // The first press puts the cursor where the game says it starts: on its board
    const start = items.findIndex((item) => item.hasAttribute("data-cursor"));
    const to = from < 0 ? Math.max(0, start) : input.nextBox(boxes, from, action);
    const next = to === null ? undefined : items[to];
    if (next) {
        mark(next);
        playSound("move");
    }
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
            // A shortcut of the browser is not a move
            if (event.ctrlKey || event.metaKey || event.altKey) return;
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
