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
 * trigger beside a sibling drawn the same way: one trigger, reached through
 * the same elements. Two parts of a page that each happen to hold one menu
 * (a header's and a panel's) are not rows, so a right-click on empty space
 * there opens neither.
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

/** The tags from `root` down to `trigger`, the shape of the template that drew it. */
function pathTo(root: Element, trigger: Element): string {
    const tags: string[] = [];
    for (let at: Element | null = trigger; at && at !== root; at = at.parentElement) {
        tags.push(at.tagName);
    }
    return tags.join("<");
}

/** Whether `element`, holding only `trigger`, repeats: a sibling of the same tag holds one trigger, reached the same way. */
function repeats(element: Element, trigger: Element): boolean {
    const parent = element.parentElement;
    if (!parent) return false;
    const shape = pathTo(element, trigger);
    return [...parent.children].some((sibling) => {
        if (sibling === element || sibling.tagName !== element.tagName) return false;
        const found = triggersIn(sibling);
        return found.length === 1 && pathTo(sibling, found[0]!) === shape;
    });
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
        if (found.length === 1 && found[0] !== at && repeats(at, found[0]!)) return found[0]!;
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
