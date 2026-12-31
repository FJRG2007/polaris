"use client";

/**
 * Handing a menu's focus to the field at the top of it.
 *
 * A menu takes focus for itself as it opens - it has to, since a menu is driven
 * by the keyboard. A menu with a search field at the top wants the opposite, and
 * the field used to try to win by taking focus a tick later. That is a race: it
 * is decided by whether the menu's own focus lands before or after that tick,
 * which depends on the animation, the machine and whether the surface was being
 * rebuilt or was already there. When the field loses it, every letter typed goes
 * to the menu's type-ahead instead - the name is never typed anywhere, and enter
 * then means whatever the jumping about had left highlighted.
 *
 * So the field stops racing and answers instead: the moment the surface itself
 * takes focus, it hands it straight on. Whatever order the two happen in, the
 * field has the last word, and there is no tick to be beaten by a slow frame.
 *
 * Only when the surface itself is the thing being focused. Focus landing on one
 * of the options is somebody having pressed an arrow key to get there, and
 * dragging them back to the field would make a menu with a search box the one
 * menu that cannot be walked with the keyboard.
 */

import type { FocusEvent, KeyboardEvent, PointerEvent } from "react";

/** What a search field marks itself with so the menu around it can find it. */
export const MENU_SEARCH_ATTRIBUTE = "data-menu-search";

/** What every search field marks itself with, whether or not it takes the focus
 *  as the menu opens, so tab can step back into it. */
export const MENU_SEARCH_FIELD_ATTRIBUTE = "data-menu-search-field";

/** The options a keyboard can land on, in the order they are drawn. */
export const MENU_OPTION_SELECTOR =
    "[role='menuitem']:not([data-disabled]), [role='menuitemcheckbox']:not([data-disabled]), [role='menuitemradio']:not([data-disabled])";

/** What a menu's own controls mark themselves with - a filter above the list,
 *  the providers down its side - so tab reaches them while the arrows and enter
 *  keep to the options. */
export const MENU_CONTROL_ATTRIBUTE = "data-menu-control";

/** Every stop of the tab key: the options, and the controls around them. */
export const MENU_STOP_SELECTOR = `${MENU_OPTION_SELECTOR}, [${MENU_CONTROL_ATTRIBUTE}]:not(:disabled)`;

/**
 * The handler a menu surface puts on its own focus.
 *
 * Does nothing at all for a menu with no search field in it, which is almost all
 * of them: those keep the ordinary behavior, where the surface holds the focus
 * and the arrow keys walk the options.
 */
export function redirectMenuFocus(event: FocusEvent<HTMLElement>): void {
    if (event.target !== event.currentTarget) return;
    const surface = event.currentTarget;
    const field = surface.querySelector<HTMLElement>(`[${MENU_SEARCH_ATTRIBUTE}]`);
    if (!field) return;
    // Without scrolling. The surface is focused again every time the pointer
    // leaves an option, and a wheel scrolling the list slides one option after
    // another out from under a pointer that never moved - so a plain focus()
    // jumped a long list back up to the field at its top on every notch.
    field.focus({ preventScroll: true });
    // Selected as well as focused, so a surface reopened with an old search in
    // it is typed over rather than typed onto. Only on the way in: focus coming
    // back from inside the surface is the pointer leaving an option, and
    // selecting then would have the next letter replace what was typed.
    const related = event.relatedTarget;
    const fromInside = related instanceof Node && surface.contains(related);
    if (fromInside) return;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
}

/**
 * Putting the keyboard back in the search field after an option was picked.
 *
 * For the menus that stay open because more than one thing can be picked. The
 * next thing somebody does there is type the next name, and focus left sitting
 * on the option they just chose sends those letters to the menu's type-ahead
 * instead of into the field - so the second tag of two is the one that has to
 * be clicked.
 *
 * A tick later, because picking is also what empties the field, and the list
 * redraws around that first.
 */
export function refocusMenuSearch(from: EventTarget | null): void {
    const origin = from instanceof HTMLElement ? from : null;
    const field = origin
        ?.closest("[data-radix-menu-content]")
        ?.querySelector<HTMLElement>(`[${MENU_SEARCH_ATTRIBUTE}]`);
    if (!field) return;
    // Without scrolling: the option just picked may sit far down a long list.
    window.setTimeout(() => field.focus({ preventScroll: true }), 0);
}

/**
 * Keeping the keyboard where the typing is.
 *
 * A menu option takes focus when the mouse passes over it - that is how a menu
 * is meant to work, and how enter commits whatever is under the pointer. In a
 * menu with a search field at the top it is the whole thing broken: the menu
 * opens directly under the pointer that just clicked the trigger, the smallest
 * movement over the list hands focus to an option, and from then on the letters
 * go to the menu's type-ahead and enter picks the option that happened to be
 * highlighted. What that looks like from outside is a search box that ignores
 * enter until you press it twice - and, quietly, an option chosen that nobody
 * asked for.
 *
 * So in a menu that has one of these fields, hovering no longer moves the
 * focus. Everything else about hovering is untouched: the option still lights up
 * (that is CSS), still activates on a click, and the arrow keys still walk the
 * list from the field. A submenu's trigger is left alone, since a submenu that
 * only opened on a click would be a worse menu than the one this is fixing.
 */
export function keepSearchFocus(event: PointerEvent<HTMLElement>): void {
    const surface = event.currentTarget;
    if (!surface.querySelector(`[${MENU_SEARCH_ATTRIBUTE}]`)) return;
    const target = event.target as HTMLElement | null;
    const item = target?.closest?.("[role='menuitem']");
    if (!item || item.getAttribute("aria-haspopup") === "menu") return;
    // Read by the option's own handler, which is what focuses it. Prevented in
    // the capture phase, so it is already true by the time that runs.
    event.preventDefault();
}

/**
 * Tab walking a menu's options, as the arrows do.
 *
 * A menu refuses tab out of the box, so in a list with a field at the top tab
 * reached the first option and then stopped dead: whatever sat further down -
 * "Create tag" under the matches, "Edit tags" under that - could only be reached
 * by the arrows or the mouse, which reads as an option that is not really there.
 * Here tab steps to the next option and shift-tab to the previous one, with the
 * search field as one more stop, wrapping round at the ends as the arrows do.
 *
 * On the surface, so it answers for focus on any option; the field answers for
 * its own tab first (see `MenuSearch`) and only what it leaves reaches here.
 */
export function tabThroughMenu(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const surface = event.currentTarget;
    const field = surface.querySelector<HTMLElement>(`[${MENU_SEARCH_FIELD_ATTRIBUTE}]`);
    const stops = [
        ...(field ? [field] : []),
        ...surface.querySelectorAll<HTMLElement>(MENU_STOP_SELECTOR)
    ];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    // Nothing to step to: left to the menu, as before.
    if (stops.length === 0 || (stops.length === 1 && at === 0)) return;
    const step = event.shiftKey ? -1 : 1;
    const next =
        at === -1
            ? stops[event.shiftKey ? stops.length - 1 : 0]!
            : stops[(at + step + stops.length) % stops.length]!;
    event.preventDefault();
    next.focus();
}
