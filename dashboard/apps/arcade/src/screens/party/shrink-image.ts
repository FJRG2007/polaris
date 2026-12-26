"use client";

/** A chosen file as a small data URL, redrawn so nothing of the original file
 *  but its pixels is kept. Null where it is no image the browser can read. */
export async function shrinkImage(file: File, maxChars: number): Promise<string | null> {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) return null;
    const canvas = document.createElement("canvas");
    for (const side of [960, 720, 480, 320]) {
        const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        // A browser with no WebP encoder answers with a PNG, which is also accepted
        const url = canvas.toDataURL("image/webp", 0.8);
        if (url.length <= maxChars) return url;
        const jpeg = canvas.toDataURL("image/jpeg", 0.75);
        if (jpeg.length <= maxChars) return jpeg;
    }
    return null;
}
