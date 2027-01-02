/**
 * Telling a reader who scrolled up from a list that moved under them.
 *
 * A browser reports a scroll a frame after it happened. Putting a list at its
 * end and having a picture load, a message open or the box shrink before that
 * report arrives reads as "the reader is above the end", though nobody touched
 * it - and a list that believes it stops following, and is left on older
 * content. So leaving the end takes a real move up: by hand, or in a list whose
 * size did not change meanwhile.
 */

/** Where a scrolling box was, and how big it was there. */
export interface ScrollPlace {
    readonly top: number;
    readonly height: number;
    readonly view: number;
}

/** How long after a wheel turn, a swipe or a key a scroll still counts as theirs. */
const BY_HAND_MS = 1_500;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export function scrollPlace(element: HTMLElement): ScrollPlace {
    return { top: element.scrollTop, height: element.scrollHeight, view: element.clientHeight };
}

/** How far below what is on screen the content goes on. */
export function belowView(place: ScrollPlace): number {
    return place.height - place.top - place.view;
}

/**
 * Whether a reader who was at the end has gone up from it.
 *
 * @param was    Where the box was last put or seen.
 * @param slack  How near the end still counts as being at it.
 * @param byHand Whether the reader just reached for the list.
 */
export function leftTheEnd(was: ScrollPlace | null, now: ScrollPlace, slack: number, byHand: boolean): boolean {
    if (belowView(now) <= slack) return false;
    if (!was) return true;
    if (now.top >= was.top) return false;
    return byHand || (now.height === was.height && now.view === was.view);
}

/** What a list listens to, to know when a person is the one scrolling it. */
export interface HandScroll {
    readonly note: () => void;
    readonly key: (event: { readonly key: string }) => void;
    /** A press on the box itself is a press on its scrollbar: held until let go. */
    readonly press: (event: { readonly target: EventTarget | null; readonly currentTarget: EventTarget | null }) => void;
    readonly recent: () => boolean;
}

export function handScroll(): HandScroll {
    let at = Number.NEGATIVE_INFINITY;
    let held = false;
    const note = () => {
        at = Date.now();
    };
    const release = () => {
        held = false;
        note();
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
    };
    return {
        note,
        key: (event) => {
            if (SCROLL_KEYS.has(event.key)) note();
        },
        press: (event) => {
            if (event.target !== event.currentTarget) return;
            held = true;
            window.addEventListener("pointerup", release);
            window.addEventListener("pointercancel", release);
        },
        recent: () => held || Date.now() - at < BY_HAND_MS
    };
}
