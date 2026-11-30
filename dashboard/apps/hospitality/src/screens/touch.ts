/**
 * Hands that are wet, gloved or in a hurry. Hospitality screens run on touch
 * POS terminals whose mouse is rarely used, so every button of the service,
 * the till and their dialogs is at least 44 px each way with any pointer, and
 * 56 px in touch mode. One class, so no screen can forget it.
 *
 * Touch mode is this device's setting (`view-prefs`: automatic, on or off),
 * put on `<html>` as `data-hosp-touch`, so a touch PC whose browser reports a
 * mouse can still be switched on, and a coarse-pointer tablet switched off.
 * Before that attribute lands (first paint), a coarse pointer already counts.
 */
export const TOUCH = [
    "min-h-11 min-w-11",
    "[html[data-hosp-touch=on]_&]:min-h-14 [html[data-hosp-touch=on]_&]:min-w-14",
    "[@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-h-14 [@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-w-14"
].join(" ");

/**
 * A control that grows with a big screen: on a 1920 px monitor the floor's
 * tables are large, so the switches and buttons around them are too, or the
 * room switcher and the zoom read smaller than a table number.
 */
export const WIDE = "2xl:h-12 2xl:px-4 2xl:text-base 2xl:[&_svg]:size-5";

/** WIDE for a square icon button. */
export const WIDE_ICON = "2xl:size-12 2xl:[&_svg]:size-5";

/**
 * The same floor for what TOUCH cannot reach: the design system's fields
 * (32 px) and the corner X of every dialog (28 px), including the ones drawn
 * in a portal outside the screen. Put once on the root of a hospitality page;
 * while it is on the page, every field and dialog close is 44 px tall.
 * Written out in full so Tailwind finds every class.
 */
export const TOUCH_PAGE = [
    "[body:has(&)_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-11",
    "[body:has(&)_[role=dialog]>button.absolute]:grid",
    "[body:has(&)_[role=dialog]>button.absolute]:size-11",
    "[body:has(&)_[role=dialog]>button.absolute]:place-items-center",
    "[body:has(&)_[role=dialog]>button.absolute]:end-1.5",
    "[body:has(&)_[role=dialog]>button.absolute]:top-1.5",
    // A long dialog title truncates before the 44 px close button, never under it.
    "[body:has(&)_[role=dialog]_h2]:pe-9",
    // Touch mode: fields a finger can hit (48 px), and more room between the
    // tiles and rows a waiter taps fastest.
    "[html[data-hosp-touch=on]:has(&)_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-12",
    "[html[data-hosp-touch=on]_&_[data-touch-grid]]:gap-3",
    // A swipe that reaches the end of a list stops there: it never drags the
    // window, bounces it, or pulls the browser's reload on a handheld.
    // Every list inside does the same, dialogs included, so one that scrolls
    // never hands the rest of a swipe on to the pane or the window behind it.
    "[html:has(&)]:overscroll-none",
    "[body:has(&)]:overscroll-none",
    "[&_*]:overscroll-contain",
    "[body:has(&)_[role=dialog]_*]:overscroll-contain"
].join(" ");
