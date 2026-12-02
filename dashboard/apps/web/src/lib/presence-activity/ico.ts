/**
 * The largest picture in a Windows `.ico` - the format of Steam's client icons
 * (`game-art-sources.ts`), which the image decoder does not read. Pure, so it is
 * tested against built files without a network.
 *
 * An icon file holds several sizes of one picture, each either a PNG (the
 * 256px ones, usually) or a bare 32-bit bitmap (older ones, Terraria's 128px).
 * Palette bitmaps are not read: an icon that has only those has a larger 32-bit
 * or PNG size beside them, or is not worth drawing at 128px.
 */

/** A picture taken out of an icon: a PNG to decode, or pixels already decoded. */
export type IconPicture =
    | { readonly format: "png"; readonly bytes: Uint8Array }
    | { readonly format: "rgba"; readonly width: number; readonly height: number; readonly pixels: Uint8Array };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** More entries than this is not an icon a game ships. */
const MAX_ENTRIES = 64;

/** Whether these bytes are an `.ico` (reserved 0, type 1, at least one picture). */
export function isIco(bytes: Uint8Array): boolean {
    if (bytes.length < 22) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint16(4, true);
    return view.getUint16(0, true) === 0 && view.getUint16(2, true) === 1 && count > 0 && count <= MAX_ENTRIES;
}

function isPng(bytes: Uint8Array): boolean {
    return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** A 32-bit, uncompressed bitmap entry as straight RGBA, top row first; null for any other bitmap. */
function bitmapPixels(entry: Uint8Array, side: number): IconPicture | null {
    if (entry.length < 40) return null;
    const view = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
    const headerSize = view.getUint32(0, true);
    const width = view.getInt32(4, true);
    // The height counts the colour rows and the mask rows below them.
    const height = view.getInt32(8, true) / 2;
    const bits = view.getUint16(14, true);
    const compression = view.getUint32(16, true);
    if (headerSize < 40 || bits !== 32 || compression !== 0) return null;
    if (width !== side || height !== side) return null;
    const rowBytes = width * 4;
    if (headerSize + rowBytes * height > entry.length) return null;
    const pixels = new Uint8Array(width * height * 4);
    let anyAlpha = false;
    for (let y = 0; y < height; y++) {
        // Bottom row first in the file.
        const from = headerSize + (height - 1 - y) * rowBytes;
        for (let x = 0; x < width; x++) {
            const source = from + x * 4;
            const target = (y * width + x) * 4;
            pixels[target] = entry[source + 2]!;
            pixels[target + 1] = entry[source + 1]!;
            pixels[target + 2] = entry[source]!;
            pixels[target + 3] = entry[source + 3]!;
            if (entry[source + 3]) anyAlpha = true;
        }
    }
    // An old icon keeps its transparency in the mask and leaves alpha at 0: opaque.
    if (!anyAlpha) for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return { format: "rgba", width, height, pixels };
}

/** The largest picture in an `.ico` that can be read, or null when it holds none. */
export function largestIconPicture(bytes: Uint8Array): IconPicture | null {
    if (!isIco(bytes)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint16(4, true);
    if (6 + count * 16 > bytes.length) return null;
    const entries: { side: number; offset: number; size: number }[] = [];
    for (let index = 0; index < count; index++) {
        const at = 6 + index * 16;
        const width = bytes[at] || 256;
        const height = bytes[at + 1] || 256;
        const size = view.getUint32(at + 8, true);
        const offset = view.getUint32(at + 12, true);
        if (width !== height || size === 0 || offset + size > bytes.length) continue;
        entries.push({ side: width, offset, size });
    }
    entries.sort((a, b) => b.side - a.side);
    for (const { side, offset, size } of entries) {
        const entry = bytes.subarray(offset, offset + size);
        if (isPng(entry)) return { format: "png", bytes: entry };
        const pixels = bitmapPixels(entry, side);
        if (pixels) return pixels;
    }
    return null;
}
