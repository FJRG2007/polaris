/**
 * The screenshot of macOS and Linux, put together in memory: a black canvas the
 * size of the area, onto which only the parts that may leave are copied. What
 * nobody listed is never drawn, and password fields are painted over after.
 * Windows does the same inside its own helper.
 *
 * Pure: pixels are BGRA, four bytes each.
 */

import type { PixelRect } from "@/shared/remote-control";

/** One picture of the screen and where it sits, in the units windows are listed in. */
export interface Frame {
    readonly rect: PixelRect;
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
}

export interface Picture {
    readonly data: Buffer;
    readonly width: number;
    readonly height: number;
}

/** Turns a picture into the JPEG that travels, no wider than asked. */
export type Encode = (picture: Picture, maxWidth: number) => { data: string; width: number; height: number; } | null;

const OPAQUE_BLACK = 0xff000000;

/** 32-bit pixels over the bytes, copied when they do not start on a boundary. */
function words(data: Uint8Array): Uint32Array {
    const aligned = data.byteOffset % 4 === 0 ? data : new Uint8Array(data);
    return new Uint32Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 4));
}

export function compose(frames: readonly Frame[], area: PixelRect, maxWidth: number, parts: readonly PixelRect[], masks: readonly PixelRect[]): Picture | null {
    if (area.width < 1 || area.height < 1 || frames.length === 0) return null;
    // Sharp enough to shrink from, never larger than what the screen has.
    const sharpest = Math.max(...frames.map((frame) => frame.width / Math.max(1, frame.rect.width)));
    const scale = Math.min(sharpest, Math.max(1, maxWidth / area.width) * 2);
    const width = Math.max(1, Math.round(area.width * scale));
    const height = Math.max(1, Math.round(area.height * scale));
    const out = new Uint32Array(width * height).fill(OPAQUE_BLACK);
    const clamp = (value: number, most: number) => Math.max(0, Math.min(most, value));

    for (const frame of frames) {
        const source = words(frame.data);
        const across = frame.width / frame.rect.width;
        const down = frame.height / frame.rect.height;
        for (const part of parts) {
            // A canvas pixel is copied only when its middle is inside the part.
            const x = Math.max(part.x, frame.rect.x);
            const y = Math.max(part.y, frame.rect.y);
            const right = Math.min(part.x + part.width, frame.rect.x + frame.rect.width);
            const bottom = Math.min(part.y + part.height, frame.rect.y + frame.rect.height);
            const fromX = clamp(Math.ceil((x - area.x) * scale - 0.5), width);
            const toX = clamp(Math.ceil((right - area.x) * scale - 0.5), width);
            const fromY = clamp(Math.ceil((y - area.y) * scale - 0.5), height);
            const toY = clamp(Math.ceil((bottom - area.y) * scale - 0.5), height);
            for (let row = fromY; row < toY; row += 1) {
                const sy = clamp(Math.floor((area.y + (row + 0.5) / scale - frame.rect.y) * down), frame.height - 1);
                for (let column = fromX; column < toX; column += 1) {
                    const sx = clamp(Math.floor((area.x + (column + 0.5) / scale - frame.rect.x) * across), frame.width - 1);
                    out[row * width + column] = (source[sy * frame.width + sx]! | OPAQUE_BLACK) >>> 0;
                }
            }
        }
    }
    // Outwards: a pixel a password field so much as touches goes black.
    for (const mask of masks) {
        const fromX = clamp(Math.floor((mask.x - area.x) * scale), width);
        const toX = clamp(Math.ceil((mask.x + mask.width - area.x) * scale), width);
        const toY = clamp(Math.ceil((mask.y + mask.height - area.y) * scale), height);
        for (let row = clamp(Math.floor((mask.y - area.y) * scale), height); row < toY; row += 1)
            if (toX > fromX) out.fill(OPAQUE_BLACK, row * width + fromX, row * width + toX);
    }
    return { data: Buffer.from(out.buffer), width, height };
}
