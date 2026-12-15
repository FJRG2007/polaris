/**
 * Polaris's own menus - the app switcher, the workspace and account menus, and
 * any popover of the session's bar - close on a press outside them, which they
 * hear on the document. The remote screen stops every press it takes (noVNC
 * keeps its mouse and touch events from the page), so a press on the session
 * never got there and an open menu stayed open over it.
 *
 * The session's frame hears the press first, in the capture phase, and when a
 * menu is open tells the document that a press landed outside it.
 */

import { useEffect, type RefObject } from "react";

/** Whether a floating menu or popover is open on the page. */
function menuOpen(doc: Document): boolean {
    return doc.querySelector("[data-radix-popper-content-wrapper]") !== null;
}

export function relayOutsidePress(event: PointerEvent, doc: Document = document): void {
    if (!menuOpen(doc)) return;
    const target = event.target instanceof Element ? event.target : null;
    // A press on the trigger of an open menu opens or closes it on its own.
    if (target?.closest('[aria-expanded="true"]')) return;
    const Press = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    doc.body.dispatchEvent(
        new Press("pointerdown", {
            bubbles: true,
            cancelable: true,
            // A touch press is dismissed on its click, which the remote screen
            // swallows too: relayed as a mouse press, it closes now.
            ...(Press === PointerEvent ? { pointerType: "mouse" } : {}),
            clientX: event.clientX,
            clientY: event.clientY,
            button: 0
        })
    );
}

/** Relays a press on `frame` while a menu is open, for as long as it is mounted. */
export function useOutsidePressRelay(frame: RefObject<HTMLElement | null>): void {
    useEffect(() => {
        const root = frame.current;
        if (!root) return;
        const onPress = (event: PointerEvent) => relayOutsidePress(event);
        root.addEventListener("pointerdown", onPress, { capture: true });
        return () => root.removeEventListener("pointerdown", onPress, { capture: true });
    }, [frame]);
}
