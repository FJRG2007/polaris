/** Where a floating panel sits, in pixels from the window's top left corner. */
export interface FloatBox {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface FloatView {
    readonly width: number;
    readonly height: number;
}

export const FLOAT_MIN = { width: 420, height: 280 } as const;

const between = (value: number, low: number, high: number) =>
    Math.min(Math.max(value, low), Math.max(low, high));

/** `box` no smaller than it can be read at and no part of it off the window,
 *  which wins when the window is smaller than that. */
export function clampBox(box: FloatBox, view: FloatView): FloatBox {
    const width = Math.min(Math.max(box.width, FLOAT_MIN.width), view.width);
    const height = Math.min(Math.max(box.height, FLOAT_MIN.height), view.height);
    return {
        x: between(box.x, 0, view.width - width),
        y: between(box.y, 0, view.height - height),
        width,
        height
    };
}

/** The place kept from last time, or the bottom right corner. */
export function keptBox(kept: string | null, view: FloatView): FloatBox {
    const [x, y, width, height] = (kept ?? "").split(",").map(Number);
    if ([x, y, width, height].every(Number.isFinite))
        return clampBox({ x: x!, y: y!, width: width!, height: height! }, view);
    return clampBox(
        { x: view.width - 672, y: view.height - 420, width: 640, height: 360 },
        view
    );
}
