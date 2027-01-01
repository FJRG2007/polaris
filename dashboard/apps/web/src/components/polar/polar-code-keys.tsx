"use client";

/**
 * Polar Code's keyboard: the `code.*` actions of the shared shortcut table
 * (`shortcuts` in @polaris/core), so they are moved from the same settings as
 * every other app's and listed in the same help sheet.
 *
 * - **Only while Code has the keyboard.** A press counts when focus is inside
 *   the Code view, or on the page itself - nothing focused - on Polar's own
 *   page or after the last click landed in the view (the transcript is text,
 *   and clicking it focuses nothing). A dialog, a menu or a picker open on top
 *   is outside the view, so its keys stay its own.
 * - **Typing wins.** In a text field only presses with Ctrl/Cmd or Alt, and
 *   Escape, are Code's; a plain letter or `?` is typed.
 * - **Escape stops a turn on the first press**, from the composer or the
 *   transcript, as Claude Code's "esc to interrupt" does. A list or a
 *   suggestion open in the composer takes it first and only closes.
 */

import { useShortcuts, type ShortcutHandler } from "@polaris/ui";
import { useEffect, useRef, type RefObject } from "react";

/** Whether a press lands in something that takes typed text. */
export function typingIn(target: EventTarget | null): boolean {
    if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
    const element = target as HTMLElement;
    if (element.isContentEditable) return true;
    return ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
}

/** Whether a press belongs to Code at all: see the module comment.
 *  `pageIsCode` says a press on the page itself, with nothing focused, is Code's. */
export function codeHasKeyboard(
    event: Pick<KeyboardEvent, "target" | "key" | "ctrlKey" | "metaKey" | "altKey">,
    root: HTMLElement | null,
    pageIsCode: boolean
): boolean {
    const target = event.target as Node | null;
    const inside = root !== null && target !== null && root.contains(target);
    const onPage = pageIsCode && typeof document !== "undefined" && target === document.body;
    if (!inside && !onPage) return false;
    if (!typingIn(event.target)) return true;
    return event.ctrlKey || event.metaKey || event.altKey || event.key === "Escape";
}

/** Listen for Code's actions while `root` is drawn. */
export function useCodeKeys(
    root: RefObject<HTMLElement | null>,
    fullPage: boolean,
    handlers: Readonly<Record<string, ShortcutHandler | undefined>>
): void {
    // Where the last click landed: in the view, the page's own presses are Code's.
    const clickedIn = useRef(false);
    useEffect(() => {
        const onPointer = (event: PointerEvent) => {
            const target = event.target as Node | null;
            clickedIn.current =
                root.current !== null && target !== null && root.current.contains(target);
        };
        window.addEventListener("pointerdown", onPointer, true);
        return () => window.removeEventListener("pointerdown", onPointer, true);
    }, [root]);
    useShortcuts(handlers, {
        when: (event) => codeHasKeyboard(event, root.current, fullPage || clickedIn.current)
    });
}

/** The session after or before `current` in the history's order, or null at an end. */
export function neighborSession(
    ids: readonly string[],
    current: string | null,
    step: 1 | -1
): string | null {
    if (ids.length === 0) return null;
    if (current === null) return step === 1 ? (ids[0] ?? null) : null;
    const at = ids.indexOf(current);
    if (at === -1) return ids[0] ?? null;
    return ids[at + step] ?? null;
}
