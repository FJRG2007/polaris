/**
 * Polaris's own tooltip for every `title` on the page, in place of the
 * browser's gray box (which Electron draws as the system's, unstyled). One
 * listener on the document: the first time the pointer rests on, or the
 * keyboard focuses, an element with a `title`, the text moves to
 * `data-polaris-title` and the `title` is left empty, so the browser never
 * shows its own, and the element keeps it as its accessible name (when it has
 * no other) or description, so a screen reader hears what it heard before.
 * A title React sets again later is moved again; a title React removes takes
 * the moved text, and the name or description made from it, with it.
 *
 * A title that only repeats text already on screen shows nothing while that
 * text fits, and shows when it is cut off (an ellipsis, a line clamp, a box
 * that hides its overflow), measured each time the pointer or keyboard
 * arrives, so a resize is taken into account. A title that says more than
 * the visible text, or names an icon, always shows.
 *
 * One tooltip element exists at a time, drawn above everything, placed above
 * the element or below it when there is no room, kept inside the window and
 * wrapped when long. It waits like the browser's before showing, shows at once
 * when moving between titled elements, and goes away on leaving, a press, a
 * scroll, Escape, or the element leaving the page.
 */

import { popupCeiling, windowControlsHeight } from "./title-bar";

/** Where a moved title is kept. */
export const TITLE_ATTRIBUTE = "data-polaris-title";
/** Which accessible attribute (`aria-label` or `aria-description`) was made from a moved title. */
const ARIA_ATTRIBUTE = "data-polaris-title-aria";
/** How long the pointer rests before the first tooltip shows. */
export const TITLE_DELAY_MS = 500;
/** How long after one hides the next shows at once. */
const TITLE_WARM_MS = 400;
/** The gap between the element and its tooltip, and the window's edge. */
const GAP = 6;
const EDGE = 8;

/** Elements whose `title` is their name for assistive technology and never a hover box. */
const SKIPPED = new Set(["IFRAME", "HTML", "HEAD", "TITLE", "STYLE", "LINK", "META"]);

/** Whether an element already has a name of its own: text, a label, or an image's alternative. */
function hasName(element: Element): boolean {
    if (
        element.getAttribute("aria-label")?.trim() ||
        element.getAttribute("aria-labelledby")?.trim()
    )
        return true;
    if (element instanceof HTMLImageElement) return Boolean(element.alt.trim());
    return Boolean(element.textContent?.trim());
}

/** Text compared without case or runs of whitespace. */
function plain(text: string): string {
    return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The text an element draws: its rendered text where the browser measures it, else all of it. */
function rendered(element: Element): string {
    const text = (element as HTMLElement).innerText;
    return plain(typeof text === "string" ? text : (element.textContent ?? ""));
}

/** Whether a box cuts off its content (sub-pixel rounding aside). */
function overflows(element: Element): boolean {
    return (
        element.scrollWidth > element.clientWidth + 1 ||
        element.scrollHeight > element.clientHeight + 1
    );
}

/** How many boxes inside a titled element are measured at most. */
const MEASURED = 200;

/**
 * Whether `text`, an element's title, is worth a tooltip: it says something
 * the element's visible text does not, or that text is cut off somewhere in
 * the element or in a wrapper that holds nothing else.
 */
export function needsTooltip(element: Element, text: string): boolean {
    const shown = rendered(element);
    const wanted = plain(text);
    if (!shown || !wanted || !shown.includes(wanted)) return true;
    if (overflows(element)) return true;
    const inside = element.getElementsByTagName("*");
    for (let index = 0; index < inside.length && index < MEASURED; index++)
        if (overflows(inside[index]!)) return true;
    for (
        let wrapper = element.parentElement;
        wrapper && wrapper !== element.ownerDocument.body;
        wrapper = wrapper.parentElement
    ) {
        if (rendered(wrapper) !== shown) break;
        if (overflows(wrapper)) return true;
    }
    return false;
}

/** Takes away the moved text and the name or description made from it. */
export function dropTitle(element: Element): void {
    const made = element.getAttribute(ARIA_ATTRIBUTE);
    if (made === "aria-label" || made === "aria-description") element.removeAttribute(made);
    element.removeAttribute(ARIA_ATTRIBUTE);
    element.removeAttribute(TITLE_ATTRIBUTE);
}

/** Whether an element's empty `title` is one this left in place of a moved one. */
function adopted(element: Element): boolean {
    return element.getAttribute("title") === "" && element.hasAttribute(TITLE_ATTRIBUTE);
}

/**
 * Moves an element's `title` aside (see the file's comment) and answers the
 * text to show, or null for an element with none.
 */
export function adoptTitle(element: Element): string | null {
    if (adopted(element)) return element.getAttribute(TITLE_ATTRIBUTE);
    const title = element.getAttribute("title");
    if (title === null) {
        dropTitle(element);
        return null;
    }
    dropTitle(element);
    const text = title.trim();
    if (!text) return null;
    element.setAttribute("title", "");
    element.setAttribute(TITLE_ATTRIBUTE, text);
    const made = !hasName(element)
        ? "aria-label"
        : !element.hasAttribute("aria-describedby") &&
            element.getAttribute("aria-label") !== text &&
            element.textContent?.trim() !== text
          ? "aria-description"
          : null;
    if (made) {
        element.setAttribute(made, text);
        element.setAttribute(ARIA_ATTRIBUTE, made);
    }
    return text;
}

/** The nearest element from `start` up that has a title to show, or null. */
export function titledFrom(start: EventTarget | null): Element | null {
    let node = start instanceof Element ? start : null;
    while (node) {
        if (SKIPPED.has(node.tagName)) return null;
        if (node.hasAttribute("title")) return node;
        node = node.parentElement;
    }
    return null;
}

/**
 * Where the tooltip goes: centered above the anchor, below when above has no
 * room, inside the window. `topInset` is the band at the top of the window the
 * tooltip cannot use - the desktop app's title bar, 0 in a browser - so one
 * over a toolbar right under it opens below instead of under the title bar.
 */
export function placeTooltip(
    anchor: DOMRect,
    tip: { width: number; height: number },
    view: { width: number; height: number },
    topInset = 0
): { left: number; top: number; side: "top" | "bottom" } {
    const ceiling = popupCeiling(EDGE, topInset);
    const above = anchor.top - GAP - tip.height;
    const side = above >= ceiling ? "top" : "bottom";
    const top =
        side === "top"
            ? above
            : Math.min(anchor.bottom + GAP, Math.max(ceiling, view.height - EDGE - tip.height));
    const centered = anchor.left + anchor.width / 2 - tip.width / 2;
    const left = Math.min(Math.max(EDGE, centered), Math.max(EDGE, view.width - EDGE - tip.width));
    return { left: Math.round(left), top: Math.round(top), side };
}

const TIP_CLASS =
    "pointer-events-none fixed z-[2147483000] max-w-[min(20rem,calc(100vw-1rem))] whitespace-pre-line break-words rounded-md border border-border-strong bg-elevated px-2 py-1 text-xs leading-snug text-foreground shadow-popover";

/**
 * Starts showing Polaris's tooltip for every `title` in `doc`. Answers the way
 * to stop, which also puts nothing back: a moved title stays moved.
 * A page without the dashboard's Tailwind (the extension's) passes its own
 * `className` for the tooltip.
 */
export function listenForTitles(
    doc: Document = document,
    options: { readonly className?: string } = {}
): () => void {
    const view = doc.defaultView;
    if (!view) return () => undefined;
    let tip: HTMLDivElement | null = null;
    let anchor: Element | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let hiddenAt = 0;

    const clearTimer = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };
    const hide = () => {
        clearTimer();
        if (tip && !tip.hidden) hiddenAt = Date.now();
        if (tip) tip.hidden = true;
        anchor = null;
    };
    const show = (element: Element, text: string) => {
        if (!element.isConnected) return hide();
        if (!tip) {
            tip = doc.createElement("div");
            tip.setAttribute("role", "tooltip");
            tip.setAttribute("aria-hidden", "true");
            tip.className = options.className ?? TIP_CLASS;
            doc.body.appendChild(tip);
        }
        tip.textContent = text;
        tip.hidden = false;
        tip.style.left = "0px";
        tip.style.top = "0px";
        const size = tip.getBoundingClientRect();
        const place = placeTooltip(
            element.getBoundingClientRect(),
            { width: size.width, height: size.height },
            { width: view.innerWidth, height: view.innerHeight },
            windowControlsHeight()
        );
        tip.style.left = `${place.left}px`;
        tip.style.top = `${place.top}px`;
        tip.dataset.side = place.side;
    };
    const arm = (element: Element) => {
        const text = adoptTitle(element);
        if (element === anchor) return;
        clearTimer();
        if (!text || !needsTooltip(element, text)) return hide();
        anchor = element;
        const warm = tip !== null && (!tip.hidden || Date.now() - hiddenAt < TITLE_WARM_MS);
        if (warm) show(element, text);
        else
            timer = setTimeout(() => {
                const now = adoptTitle(element);
                if (anchor === element && now && needsTooltip(element, now)) show(element, now);
                else if (anchor === element) hide();
            }, TITLE_DELAY_MS);
    };

    const over = (event: Event) => {
        const element = titledFrom(event.target);
        if (element) arm(element);
        else if (anchor) hide();
    };
    const out = (event: Event) => {
        if (!anchor) return;
        const next = (event as MouseEvent | FocusEvent).relatedTarget;
        if (next instanceof Node && anchor.contains(next)) return;
        hide();
    };
    const focusIn = (event: Event) => {
        const target = event.target;
        // Only a keyboard's focus shows one, as a hover does; a click's focus does not.
        if (!(target instanceof Element) || !target.matches(":focus-visible")) return;
        const element = titledFrom(target);
        if (element) arm(element);
    };
    const key = (event: Event) => {
        if ((event as KeyboardEvent).key === "Escape") hide();
    };

    // React only ever sets or removes a `title`; either one replaces the moved text.
    const watcher = new view.MutationObserver((records) => {
        for (const record of records) {
            const element = record.target;
            if (
                !(element instanceof view.Element) ||
                record.oldValue !== "" ||
                adopted(element) ||
                !element.hasAttribute(TITLE_ATTRIBUTE)
            )
                continue;
            const text = element.hasAttribute("title")
                ? adoptTitle(element)
                : (dropTitle(element), null);
            if (element !== anchor) continue;
            if (text && !needsTooltip(element, text)) hide();
            else if (text && tip && !tip.hidden) show(element, text);
            else if (!text) hide();
        }
    });
    watcher.observe(doc, {
        subtree: true,
        attributes: true,
        attributeFilter: ["title"],
        attributeOldValue: true
    });

    doc.addEventListener("pointerover", over, true);
    doc.addEventListener("pointerout", out, true);
    doc.addEventListener("focusin", focusIn, true);
    doc.addEventListener("focusout", out, true);
    doc.addEventListener("pointerdown", hide, true);
    doc.addEventListener("keydown", key, true);
    doc.addEventListener("scroll", hide, true);
    view.addEventListener("blur", hide);
    return () => {
        hide();
        watcher.disconnect();
        doc.removeEventListener("pointerover", over, true);
        doc.removeEventListener("pointerout", out, true);
        doc.removeEventListener("focusin", focusIn, true);
        doc.removeEventListener("focusout", out, true);
        doc.removeEventListener("pointerdown", hide, true);
        doc.removeEventListener("keydown", key, true);
        doc.removeEventListener("scroll", hide, true);
        view.removeEventListener("blur", hide);
        tip?.remove();
        tip = null;
    };
}
