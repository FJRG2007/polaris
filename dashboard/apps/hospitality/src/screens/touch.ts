/**
 * Hands that are wet, gloved or in a hurry. Hospitality screens run on touch
 * POS terminals whose mouse is rarely used, so every button of the service,
 * the till and their dialogs is at least 44 px each way with any pointer, and
 * 56 px on a touch screen. One class, so no screen can forget it.
 */
export const TOUCH = "min-h-11 min-w-11 [@media(any-pointer:coarse)]:min-h-14 [@media(any-pointer:coarse)]:min-w-14";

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
    // A swipe that reaches the end of a list stops there: it never drags the
    // window, bounces it, or pulls the browser's reload on a handheld.
    // Every list inside does the same, dialogs included, so one that scrolls
    // never hands the rest of a swipe on to the pane or the window behind it.
    "[html:has(&)]:overscroll-none",
    "[body:has(&)]:overscroll-none",
    "[&_*]:overscroll-contain",
    "[body:has(&)_[role=dialog]_*]:overscroll-contain"
].join(" ");
