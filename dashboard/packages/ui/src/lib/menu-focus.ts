/**
 * Keeping focus in a field that a menu put on the screen.
 *
 * Choosing "rename" or "new list" replaces a row with an input, and two things
 * take that input's focus away before anybody can type into it: the menu traps
 * focus while it is still on screen, and it hands focus back to whatever opened
 * it once it goes. A blur that commits or cancels then throws the row away, so
 * the affordance looks broken rather than merely fiddly.
 *
 * Both halves are needed: this stops the hand-back, and `useDeferredFocus`
 * claims focus once the menu is gone rather than while it is still trapping it.
 */

/** Pass as a menu's `onCloseAutoFocus` when its items hand focus to something
 *  rendered in their place. */
export function keepFocusOnClose(event: Event): void {
    event.preventDefault();
}

/**
 * Leaving the focus where it went while a menu fades out.
 *
 * A menu stays on the screen for its exit animation after it has closed, and
 * an option in it still answers the pointer: moving over one focuses it, and
 * leaving one focuses the menu itself. Choosing Edit leaves the pointer resting
 * on the option, and the option shrinks out from under it as the menu fades -
 * which is a pointer leaving it. So the menu took the focus back from the box
 * Edit had just put it in, the next letters went to the menu's type-ahead, and
 * when the menu was gone the focus was nowhere at all: one or two letters of a
 * correction reached the box (BUG-0223).
 *
 * Read by the option's own handler, which is what moves the focus, and which
 * skips its work for an event already prevented. A menu that has closed has
 * nothing left to point at, so nothing in it may take the focus.
 */
export function ignorePointerWhileClosing(event: { target: EventTarget; preventDefault(): void }): void {
    const node = event.target instanceof Element ? event.target : null;
    const surface = node?.closest("[data-radix-menu-content]");
    if (surface?.getAttribute("data-state") === "closed") event.preventDefault();
}
