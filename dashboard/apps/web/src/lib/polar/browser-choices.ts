/**
 * Where the drawn list of a page's `<select>` sits, and how the keyboard moves
 * through it. Client-safe and pure.
 */

export interface Choice {
    readonly label: string;
    readonly disabled: boolean;
}

interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

const percent = (value: number) => `${Math.round(Math.min(100, Math.max(0, value)) * 100) / 100}%`;

/** Under the field, or above it when the field is in the lower half, never past
 *  the far edge of the picture. Percentages, so it follows the picture's size. */
export function listPlace(box: Box, page: { readonly width: number; readonly height: number }) {
    const top = (box.y / page.height) * 100;
    const bottom = ((box.y + box.height) / page.height) * 100;
    const left = (box.x / page.width) * 100;
    const below = (top + bottom) / 2 <= 50;
    // A field near the far side is lined up from that side instead.
    const sideways = left > 60 ? { right: 0 } : { left: percent(left) };
    return {
        ...sideways,
        ...(below ? { top: percent(bottom) } : { bottom: percent(100 - top) }),
        maxHeight: `min(18rem, max(8rem, ${percent(below ? 100 - bottom : top)}))`
    };
}

/** Where an arrow, Home, End or a page key lands, skipping what is disabled. */
export function movedAt(options: readonly Choice[], key: string, from: number): number {
    const last = options.length - 1;
    const plan: Record<string, [number, number]> = {
        ArrowDown: [from + 1, 1],
        ArrowUp: [from - 1, -1],
        Home: [0, 1],
        End: [last, -1],
        PageDown: [Math.min(last, from + 10), -1],
        PageUp: [Math.max(0, from - 10), 1]
    };
    const move = plan[key];
    if (!move) return from;
    const [start, step] = move;
    for (let at = start; at >= 0 && at <= last; at += step) if (!options[at]?.disabled) return at;
    return from;
}

/** The next choice that starts with what was typed. One letter repeated walks
 *  through the ones starting with it. */
export function typedAt(options: readonly Choice[], typed: string, from: number): number {
    const text = typed.toLocaleLowerCase();
    const repeated = [...text].every((letter) => letter === text[0]);
    const wanted = repeated ? text.slice(0, 1) : text;
    const first = repeated ? from + 1 : from;
    for (let step = 0; step < options.length; step++) {
        const at = (first + step) % options.length;
        const one = options[at];
        if (one && !one.disabled && one.label.toLocaleLowerCase().startsWith(wanted)) return at;
    }
    return from;
}
