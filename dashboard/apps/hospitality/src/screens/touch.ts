/**
 * Hands that are wet, gloved or in a hurry, and the rest of Polaris.
 *
 * The standard view is drawn at Polaris's own density, the same as every other
 * app: a desk with a mouse gets the design system's sizes untouched. The floors
 * come from the two settings of this device (`view-prefs`), put on `<html>`:
 *
 * - touch mode (`data-hosp-touch=on`: automatic on a touch screen, or switched
 *   on): every button at least 44 px each way, the size a finger hits;
 * - the basic view (`data-hosp-view=basic`): big targets, at least 56 px, with
 *   or without touch.
 *
 * Before the attribute lands (first paint), a coarse pointer already counts as
 * touch. One class, so no screen can forget it. The basic floor carries `body`
 * in its selector so it outranks the touch floor whatever order the two rules
 * are emitted in.
 */
export const TOUCH = [
    "[html[data-hosp-touch=on]_&]:min-h-11 [html[data-hosp-touch=on]_&]:min-w-11",
    "[@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-h-11 [@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-w-11",
    "[html[data-hosp-view=basic]_body_&]:min-h-14 [html[data-hosp-view=basic]_body_&]:min-w-14"
].join(" ");

/**
 * TOUCH for a row, a field or a wide control: the same floors on the height
 * only, so the width keeps following the content. Rows of a list and labels
 * that toggle a switch use it; in the standard view on a desk they keep their
 * natural height.
 */
export const TOUCH_ROW = [
    "[html[data-hosp-touch=on]_&]:min-h-11",
    "[@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-h-11",
    "[html[data-hosp-view=basic]_body_&]:min-h-14"
].join(" ");

/**
 * The 56 px height for a finger in touch mode as well as in the basic view: a
 * settings row whose whole width flips its switch, a key of the PIN pad. The
 * standard view on a desk keeps the natural or design-system height.
 */
export const TOUCH_TALL = [
    "[html[data-hosp-touch=on]_&]:min-h-14",
    "[@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:min-h-14",
    "[html[data-hosp-view=basic]_body_&]:min-h-14"
].join(" ");

/**
 * A control that grows with a big screen when it is used by hand: on a 1920 px
 * touch monitor the floor's tables are large, so the switches and buttons
 * around them are too, or the room switcher and the zoom read smaller than a
 * table number. Only in touch mode and the basic view: on a desk with a mouse
 * the standard view keeps Polaris's sizes however wide the monitor is.
 */
export const WIDE = [
    "[html[data-hosp-touch=on]_&]:2xl:h-12 [html[data-hosp-touch=on]_&]:2xl:px-4 [html[data-hosp-touch=on]_&]:2xl:text-base [html[data-hosp-touch=on]_&]:2xl:[&_svg]:size-5",
    "[html[data-hosp-view=basic]_&]:2xl:h-12 [html[data-hosp-view=basic]_&]:2xl:px-4 [html[data-hosp-view=basic]_&]:2xl:text-base [html[data-hosp-view=basic]_&]:2xl:[&_svg]:size-5"
].join(" ");

/** WIDE for a square icon button. */
export const WIDE_ICON = [
    "[html[data-hosp-touch=on]_&]:2xl:size-12 [html[data-hosp-touch=on]_&]:2xl:[&_svg]:size-5",
    "[html[data-hosp-view=basic]_&]:2xl:size-12 [html[data-hosp-view=basic]_&]:2xl:[&_svg]:size-5"
].join(" ");

/**
 * The same floors for what TOUCH cannot reach: the design system's fields
 * (32 px) and the corner X of every dialog (28 px), including the ones drawn in
 * a portal outside the screen. Put once on the root of a hospitality page; in
 * touch mode every field and dialog close is 44 px, in the basic view 56 px,
 * and in the standard view on a desk they keep Polaris's own size.
 * Written out in full so Tailwind finds every class.
 */
export const TOUCH_PAGE = [
    "[html[data-hosp-touch=on]:has(&)_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-11",
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:grid",
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:size-11",
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:place-items-center",
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:end-1.5",
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:top-1.5",
    // A long dialog title truncates before the 44 px close button, never under it.
    "[html[data-hosp-touch=on]:has(&)_[role=dialog]_h2]:pe-9",
    // The basic view: fields and the dialog close as big as its buttons.
    "[html[data-hosp-view=basic]:has(&)_body_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-14",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:grid",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:size-14",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:place-items-center",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:end-1.5",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:top-1.5",
    "[html[data-hosp-view=basic]:has(&)_body_[role=dialog]_h2]:pe-12",
    // Rows and chips drawn at 48 px of their own (the product search, a category,
    // a refund line) carry data-hosp-tap and reach the basic view's 56 px.
    "[html[data-hosp-view=basic]:has(&)_body_[data-hosp-tap]]:min-h-14",
    // Polaris draws table headings in the subtle gray at 11 px, below 4.5:1 on
    // every theme; read at arm's length here, they take the muted gray.
    "[&_thead_th]:text-muted-foreground",
    // More room between the tiles and rows a waiter taps fastest.
    "[html[data-hosp-touch=on]_&_[data-touch-grid]]:gap-3",
    "[html[data-hosp-view=basic]_&_[data-touch-grid]]:gap-3",
    // A swipe that reaches the end of a list stops there: it never drags the
    // window, bounces it, or pulls the browser's reload on a handheld.
    // Every list inside does the same, dialogs included, so one that scrolls
    // never hands the rest of a swipe on to the pane or the window behind it.
    "[html:has(&)]:overscroll-none",
    "[body:has(&)]:overscroll-none",
    "[&_*]:overscroll-contain",
    "[body:has(&)_[role=dialog]_*]:overscroll-contain"
].join(" ");

/**
 * The line under a field or a title that says what it is for. Polaris's own
 * hint (`settingType.hint`) is 11 px in the subtle gray, which reads below 4.5:1
 * on the dark themes; at a bar these lines carry instructions ("open the till
 * here and keep charging") read at arm's length, so they use the muted gray at
 * 12 px instead.
 */
export const HINT = "text-xs leading-snug text-muted-foreground";
