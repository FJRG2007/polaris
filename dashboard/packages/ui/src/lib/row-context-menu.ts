"use client";

/**
 * A right-click on a row opens the row's own menu, the one behind its three
 * dots, at the pointer: every list and table in Polaris that has a row menu
 * gets it, with nothing to wire per screen. A screen that draws its own
 * right-click menu keeps it (its handler runs first and claims the event), and
 * a link, an image, a field, a text selection or Shift held keep the browser's.
 *
 * A row is a table row, an element marked `role="row"` or `data-row`, or -
 * for the lists drawn as plain boxes - an element holding exactly one menu
 * trigger whose siblings hold one each.
 */

/** Set on every `DropdownMenuTrigger`, so a row's menu can be found. */
export const MENU_TRIGGER_ATTR = "data-menu-trigger";

const EXPLICIT_ROW = "tr, [role='row'], [data-row]";
const KEEP_NATIVE =
    "a[href], img, input, textarea, select, [contenteditable=''], [contenteditable='true'], [data-native-context-menu]";

function triggersIn(element: Element): HTMLElement[] {
    return [...element.querySelectorAll<HTMLElement>(`[${MENU_TRIGGER_ATTR}]`)].filter(
        (trigger) =>
            !trigger.hasAttribute("disabled") && trigger.getAttribute("aria-disabled") !== "true"
    );
}

/** Whether `element` repeats: its parent holds at least one other child with a menu trigger of its own. */
function repeats(element: Element): boolean {
    const parent = element.parentElement;
    if (!parent) return false;
    return [...parent.children].some(
        (sibling) => sibling !== element && triggersIn(sibling).length > 0
    );
}

/** The menu trigger of the row `target` is in, or null when it is in no row with exactly one. Pure on the DOM. */
export function rowMenuTrigger(target: Element): HTMLElement | null {
    if (target.closest(KEEP_NATIVE)) return null;
    const explicit = target.closest(EXPLICIT_ROW);
    if (explicit) {
        const found = triggersIn(explicit);
        return found.length === 1 ? found[0]! : null;
    }
    for (
        let at: Element | null = target;
        at && at !== at.ownerDocument.body;
        at = at.parentElement
    ) {
        const found = triggersIn(at);
        if (found.length > 1) return null;
        if (found.length === 1 && found[0] !== at && repeats(at)) return found[0]!;
    }
    return null;
}

/**
 * Opens the menu `trigger` holds, placed at the point instead of beside the
 * trigger: the menu is positioned from the trigger's box, so for as long as it
 * is open that box is the point.
 */
export function openAtPoint(trigger: HTMLElement, x: number, y: number): void {
    const point = () => new DOMRect(x, y, 0, 0);
    Object.defineProperty(trigger, "getBoundingClientRect", { value: point, configurable: true });
    let opened = false;
    const restore = () => {
        Reflect.deleteProperty(trigger, "getBoundingClientRect");
        watch.disconnect();
    };
    const watch = new MutationObserver(() => {
        if (trigger.getAttribute("aria-expanded") === "true") opened = true;
        else if (opened) restore();
    });
    watch.observe(trigger, { attributes: true, attributeFilter: ["aria-expanded"] });
    const view = trigger.ownerDocument.defaultView;
    const Pointer = view?.PointerEvent ?? view?.MouseEvent ?? MouseEvent;
    trigger.dispatchEvent(
        new Pointer("pointerdown", { bubbles: true, cancelable: true, button: 0, ctrlKey: false })
    );
    // A trigger that never opened gives its box back.
    setTimeout(() => {
        if (!opened && trigger.getAttribute("aria-expanded") !== "true") restore();
    }, 1_000);
}

/** Listens on `doc` for right-clicks on rows; returns what stops it. */
export function listenForRowMenus(doc: Document): () => void {
    const onContextMenu = (event: MouseEvent) => {
        if (event.defaultPrevented || event.shiftKey || !(event.target instanceof Element)) return;
        const selected = doc.getSelection();
        if (selected && !selected.isCollapsed && selected.toString().trim() !== "") return;
        const trigger = rowMenuTrigger(event.target);
        if (!trigger) return;
        event.preventDefault();
        openAtPoint(trigger, event.clientX, event.clientY);
    };
    doc.addEventListener("contextmenu", onContextMenu);
    return () => doc.removeEventListener("contextmenu", onContextMenu);
}
