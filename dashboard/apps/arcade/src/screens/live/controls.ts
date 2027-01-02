"use client";

/**
 * Steering a real-time game: keys (a TV remote sends the same ones), a mouse or
 * a finger, and gamepads. A way once taken is kept until another is asked for,
 * so a remote with no held keys steers as well as a stick. A gamepad steers only
 * once its stick has been seen at rest: a trigger or a worn stick that never
 * centers would otherwise turn the player away from the mouse on its own.
 */

import { readPads } from "../../lib/controllers/input";
import { useEffect, useRef, type RefObject } from "react";
import type { LiveInput, LiveKind } from "../../lib/live/types";

/** Up, left, down, right for each player sharing a keyboard. */
const KEYS = [
    ["arrowup", "arrowleft", "arrowdown", "arrowright"],
    ["w", "a", "s", "d"],
    ["i", "j", "k", "l"],
    ["8", "4", "5", "6"]
] as const;

/** How far a finger travels before it is a swipe, and a full push of a stick. */
const SWIPE_PX = 24;
const STICK_PX = 60;
const DEAD = 0.25;

export interface Steer {
    /** The way player 0 is swimming, for drawing ahead of the server. */
    x: number;
    y: number;
    dir: number | null;
}

export function dirOf(x: number, y: number): number {
    return Math.abs(x) > Math.abs(y) ? (x < 0 ? 1 : 3) : y < 0 ? 0 : 2;
}

export function useControls({
    kind,
    players,
    surface,
    send,
    onMenu,
    paused
}: {
    kind: LiveKind;
    players: number;
    /** What is touched and pointed at. */
    surface: RefObject<HTMLElement | null>;
    send: (player: number, input: LiveInput) => void;
    onMenu: () => void;
    paused: boolean;
}) {
    const steer = useRef<Steer>({ x: 0, y: 0, dir: null });
    const sent = useRef(send);
    const menu = useRef(onMenu);
    sent.current = send;
    menu.current = onMenu;

    useEffect(() => {
        if (paused) return;
        const arena = kind === "tidepool";
        const point = (player: number, x: number, y: number) => {
            if (arena) {
                if (!player) [steer.current.x, steer.current.y] = [x, y];
                sent.current(player, { x, y });
            } else {
                const dir = dirOf(x, y);
                if (!player) steer.current.dir = dir;
                sent.current(player, { dir });
            }
        };
        const act = (player: number, press: "split" | "eject") => {
            const { x, y } = steer.current;
            if (arena) sent.current(player, { x, y, [press]: true });
        };

        const held = new Set<string>();
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, [role="dialog"]')) return;
            const key = event.key.toLowerCase();
            if (key === "escape" || key === "p") return menu.current();
            if (arena && (key === " " || key === "e" || (key === "enter" && !target?.closest("button")))) {
                event.preventDefault();
                if (!event.repeat) act(0, key === "e" ? "eject" : "split");
                return;
            }
            const found = KEYS.findIndex((keys) => (keys as readonly string[]).includes(key));
            if (found < 0) return;
            event.preventDefault();
            held.add(key);
            // With one player every set of keys is theirs
            const player = players > 1 ? found : 0;
            if (player >= players) return;
            const keys = KEYS[found]!;
            if (!arena) return point(player, ...VECTORS[(keys as readonly string[]).indexOf(key)]!);
            swim(found);
        };
        /** The way the keys of one set held now point, once any are. */
        const swim = (found: number) => {
            const player = players > 1 ? found : 0;
            if (player >= players) return;
            const keys = KEYS[found]!;
            const x = Number(held.has(keys[3])) - Number(held.has(keys[1]));
            const y = Number(held.has(keys[2])) - Number(held.has(keys[0]));
            const length = Math.hypot(x, y);
            // Every key of the set let go stops the creature; it does not swim on alone
            point(player, length ? x / length : 0, length ? y / length : 0);
        };
        // Letting go of one of two keys leaves the other's way, not the diagonal
        const onKeyUp = (event: KeyboardEvent) => {
            const key = event.key.toLowerCase();
            if (!held.delete(key) || !arena) return;
            const found = KEYS.findIndex((keys) => (keys as readonly string[]).includes(key));
            if (found >= 0) swim(found);
        };
        const onBlur = () => held.clear();
        window.addEventListener("keydown", onKey);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);

        const node = surface.current;
        let origin: { x: number; y: number; id: number } | null = null;
        const onDown = (event: PointerEvent) => {
            if (event.pointerType === "mouse") return;
            origin = { x: event.clientX, y: event.clientY, id: event.pointerId };
        };
        const onMove = (event: PointerEvent) => {
            if (!node) return;
            if (event.pointerType === "mouse") {
                // The mouse leads from the middle of the screen
                if (!arena) return;
                const box = node.getBoundingClientRect();
                const x = event.clientX - box.left - box.width / 2;
                const y = event.clientY - box.top - box.height / 2;
                const length = Math.max(STICK_PX, Math.hypot(x, y));
                return point(0, x / length, y / length);
            }
            if (!origin || origin.id !== event.pointerId) return;
            const x = event.clientX - origin.x;
            const y = event.clientY - origin.y;
            const gone = Math.hypot(x, y);
            if (arena) {
                const length = Math.max(STICK_PX, gone);
                point(0, x / length, y / length);
            } else if (gone >= SWIPE_PX) {
                point(0, x, y);
                // The next swipe starts from here, without lifting the finger
                origin = { ...origin, x: event.clientX, y: event.clientY };
            }
        };
        const onUp = (event: PointerEvent) => {
            if (!origin || origin.id !== event.pointerId) return;
            origin = null;
            // A finger lifted off the pool lets the creature rest, like a stick let go
            if (arena) point(0, 0, 0);
        };
        node?.addEventListener("pointerdown", onDown);
        node?.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);

        let frame = 0;
        const last = new Map<number, string>();
        const pressed = new Set<string>();
        const rested = new Set<string>();
        const poll = () => {
            readPads().forEach((pad, index) => {
                const player = players > 1 ? index : 0;
                const edge = (name: string, down: boolean, run: () => void) => {
                    const key = `${pad.index}:${name}`;
                    if (down && !pressed.has(key)) run();
                    if (down) pressed.add(key);
                    else pressed.delete(key);
                };
                edge("start", pad.actions.start, () => menu.current());
                if (player >= players) return;
                edge("split", pad.buttons[0]! > 0.5, () => act(player, "split"));
                edge("eject", pad.buttons[2]! > 0.5, () => act(player, "eject"));
                let [x = 0, y = 0] = pad.axes;
                const seen = `${pad.index}:${pad.id}`;
                if (Math.hypot(x, y) < DEAD) rested.add(seen);
                if (pad.actions.up || pad.actions.down || pad.actions.left || pad.actions.right) {
                    if (Math.hypot(x, y) < DEAD) {
                        x = Number(pad.actions.right) - Number(pad.actions.left);
                        y = Number(pad.actions.down) - Number(pad.actions.up);
                    }
                }
                if (!rested.has(seen)) return;
                if (Math.hypot(x, y) < DEAD) {
                    // A stick let go stops the creature once, then the mouse may lead
                    if (arena && last.get(player) !== "rest" && last.has(player)) {
                        last.set(player, "rest");
                        point(player, 0, 0);
                    }
                    return;
                }
                const length = Math.max(1, Math.hypot(x, y));
                const key = `${(x / length).toFixed(1)},${(y / length).toFixed(1)}`;
                if (last.get(player) === key) return;
                last.set(player, key);
                point(player, x / length, y / length);
            });
            frame = requestAnimationFrame(poll);
        };
        frame = requestAnimationFrame(poll);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", onBlur);
            node?.removeEventListener("pointerdown", onDown);
            node?.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
        };
    }, [kind, players, surface, paused]);

    return steer;
}

const VECTORS: readonly [number, number][] = [
    [0, -1],
    [-1, 0],
    [0, 1],
    [1, 0]
];
