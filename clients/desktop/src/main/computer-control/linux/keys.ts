/** Keys and characters as the X server names them. Pure. */

import { SCAN_CODES } from "@/shared/remote-control";

/** Keys whose Linux (evdev) number is not their PC scan code. */
const EVDEV: Readonly<Record<string, number>> = {
    NumLock: 69, NumpadEnter: 96, ControlRight: 97, NumpadDivide: 98, PrintScreen: 99, AltRight: 100, Home: 102, ArrowUp: 103, PageUp: 104,
    ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Insert: 110, Delete: 111, MetaLeft: 125, MetaRight: 126, ContextMenu: 127
};

export const XK_RETURN = 0xff0d;
export const XK_TAB = 0xff09;

export interface KeyPlace {
    readonly code: number;
    readonly shift: boolean;
}

/** An X keycode is the evdev number plus eight. */
export function xKeycode(code: string, layout: ReadonlyMap<number, KeyPlace>): number | null {
    // A letter is wherever the layout has it, so a shortcut means the same letter.
    const letter = /^Key([A-Z])$/.exec(code)?.[1];
    if (letter) {
        const place = layout.get(letter.toLowerCase().charCodeAt(0));
        if (place) return place.code;
    }
    const evdev = EVDEV[code] ?? SCAN_CODES[code]?.[0];
    return evdev === undefined ? null : evdev + 8;
}

export function keysymOf(character: string): number {
    if (character === "\n") return XK_RETURN;
    if (character === "\t") return XK_TAB;
    const point = character.codePointAt(0)!;
    return (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff) ? point : 0x01000000 + point;
}

/** Where each keysym is, plain or with Shift, and a keycode nothing uses. */
export function layoutOf(keysyms: readonly number[], per: number, first: number): { places: ReadonlyMap<number, KeyPlace>; spare: number; } {
    const places = new Map<number, KeyPlace>();
    let spare = first + keysyms.length / per - 1;
    for (let row = 0; row * per < keysyms.length; row += 1) {
        const symbols = keysyms.slice(row * per, (row + 1) * per);
        if (symbols.every((symbol) => symbol === 0)) spare = first + row;
        for (let column = 0; column < Math.min(2, per); column += 1) {
            const symbol = symbols[column]!;
            if (symbol && !places.has(symbol)) places.set(symbol, { code: first + row, shift: column === 1 });
        }
    }
    return { places, spare };
}
