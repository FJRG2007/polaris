"use client";

/**
 * An option too long for its menu slides sideways to show the rest of itself,
 * the way Discord's pickers do, instead of staying cut at "...".
 *
 * It runs on the row under the pointer or holding keyboard focus, and only on
 * the text inside that row which is actually cut: an element that clips its
 * overflow on one line (`truncate`, or anything with the same three rules) and
 * is wider inside than it is outside. Everything else in the menu stays still.
 * The text is moved by scrolling the clipped element rather than by a
 * transform, so nothing has to be wrapped or measured ahead of time and every
 * existing `truncate` span in a menu takes part without being edited.
 *
 * Someone who asked the system for reduced motion gets the whole text laid out
 * on as many lines as it needs instead, for as long as the row is active.
 */

import { useEffect } from "react";

/** The rows that take part: every option and item of a listbox or menu. */
const ROW = '[role="option"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';

/** Speed of the slide, in px per second - slow enough to read while it moves. */
export const MARQUEE_SPEED = 40;
/** How long the start of the text is held before it begins to move, in ms. */
export const MARQUEE_HOLD_START = 700;
/** How long the end of the text is held before it slides back, in ms. */
export const MARQUEE_HOLD_END = 1200;

/** Less than this past the edge is a rounding difference, not cut text. */
const CUT_TOLERANCE = 1;

/**
 * How far along a text `distance` px longer than its box has moved `elapsed`
 * ms after its row became active: held at the start, slid to the end, held
 * there, slid back, and round again.
 */
export function marqueeOffset(elapsed: number, distance: number): number {
    if (distance <= 0) return 0;
    const travel = (distance / MARQUEE_SPEED) * 1000;
    const cycle = MARQUEE_HOLD_START + travel + MARQUEE_HOLD_END + travel;
    const t = elapsed % cycle;
    if (t < MARQUEE_HOLD_START) return 0;
    if (t < MARQUEE_HOLD_START + travel) return ((t - MARQUEE_HOLD_START) / travel) * distance;
    if (t < MARQUEE_HOLD_START + travel + MARQUEE_HOLD_END) return distance;
    return distance - ((t - MARQUEE_HOLD_START - travel - MARQUEE_HOLD_END) / travel) * distance;
}

/** The elements inside `row` (itself included) whose single line of text is cut. */
export function cutTexts(row: HTMLElement): HTMLElement[] {
    const candidates = [row, ...Array.from(row.querySelectorAll<HTMLElement>("*"))];
    return candidates.filter((element) => {
        if (element.scrollWidth - element.clientWidth <= CUT_TOLERANCE) return false;
        const style = getComputedStyle(element);
        // The shorthand as well: not every engine resolves it into its longhands.
        const clips = style.overflowX === "hidden" || style.overflow === "hidden";
        return clips && style.whiteSpace === "nowrap";
    });
}

function prefersReducedMotion(): boolean {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Lays the cut texts of `row` out in full; the returned function undoes it. */
function unfold(row: HTMLElement, texts: HTMLElement[]): () => void {
    const height = row.style.height;
    const minHeight = row.style.minHeight;
    // A row drawn at a fixed height would otherwise let the extra lines spill
    // over the rows around it.
    row.style.minHeight = `${row.offsetHeight}px`;
    row.style.height = "auto";
    const before = texts.map((text) => ({
        text,
        whiteSpace: text.style.whiteSpace,
        overflowWrap: text.style.overflowWrap
    }));
    for (const text of texts) {
        text.style.whiteSpace = "normal";
        text.style.overflowWrap = "anywhere";
    }
    return () => {
        row.style.height = height;
        row.style.minHeight = minHeight;
        for (const { text, whiteSpace, overflowWrap } of before) {
            text.style.whiteSpace = whiteSpace;
            text.style.overflowWrap = overflowWrap;
        }
    };
}

/** Slides the cut texts of `row` until the returned function is called. */
function slide(row: HTMLElement, texts: HTMLElement[]): () => void {
    // Right-to-left text scrolls towards negative offsets.
    const moves = texts.map((text) => ({
        text,
        distance: text.scrollWidth - text.clientWidth,
        sign: getComputedStyle(text).direction === "rtl" ? -1 : 1,
        textOverflow: text.style.textOverflow
    }));
    for (const { text } of moves) text.style.textOverflow = "clip";
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
        // A menu that closed took the row with it.
        if (!row.isConnected) return;
        for (const { text, distance, sign } of moves) {
            text.scrollLeft = sign * marqueeOffset(now - start, distance);
        }
        frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
        cancelAnimationFrame(frame);
        for (const { text, textOverflow } of moves) {
            text.scrollLeft = 0;
            text.style.textOverflow = textOverflow;
        }
    };
}

let installed = false;
let active: { row: HTMLElement; stop: () => void } | null = null;

function activate(target: EventTarget | null): void {
    const row = target instanceof Element ? target.closest<HTMLElement>(ROW) : null;
    if (row === (active?.row ?? null)) return;
    active?.stop();
    active = null;
    if (!row) return;
    const texts = cutTexts(row);
    if (texts.length === 0) return;
    active = { row, stop: prefersReducedMotion() ? unfold(row, texts) : slide(row, texts) };
}

/**
 * Starts watching for active menu rows, once for the whole page. Called by
 * every menu and select surface, so it is on wherever an option can be shown
 * and costs two listeners however many menus there are.
 */
export function installOverflowMarquee(): void {
    if (installed || typeof document === "undefined") return;
    installed = true;
    document.addEventListener("pointerover", (event) => activate(event.target), true);
    document.addEventListener("focusin", (event) => activate(event.target), true);
}

/** Test seam: forgets the active row and the installed listeners' state. */
export function resetOverflowMarquee(): void {
    active?.stop();
    active = null;
}

/** Hook form of `installOverflowMarquee`, for the menu surfaces. */
export function useOverflowMarquee(): void {
    useEffect(installOverflowMarquee, []);
}
