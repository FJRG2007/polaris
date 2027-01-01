/**
 * A photo too large to attach, or in a format the assistant does not take
 * (HEIC, where this browser can read it), is redrawn as a JPEG before it is
 * uploaded. Client only; `shrinkableImage` is pure.
 */

/** Formats redrawn without losing what they are: no animation, no vectors. */
const REDRAWN = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
/** Longest side of each attempt, largest first. */
const SIDES = [4096, 2560, 1600];

/** Whether a file has to be redrawn to be attached, and can be. */
export function shrinkableImage(
    file: { readonly type: string; readonly size: number },
    accepted: readonly string[],
    maxBytes: number
): boolean {
    if (!REDRAWN.includes(file.type)) return false;
    return file.size > maxBytes || !accepted.includes(file.type);
}

/** The file as a JPEG within `maxBytes`, or null when this browser cannot. */
export async function shrinkImage(file: File, maxBytes: number): Promise<File | null> {
    if (typeof createImageBitmap !== "function") return null;
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) return null;
    try {
        for (const side of SIDES) {
            const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext("2d");
            if (!context) return null;
            // JPEG has no transparency: what was see-through reads as white.
            context.fillStyle = "white";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise<Blob | null>((done) =>
                canvas.toBlob(done, "image/jpeg", 0.85)
            );
            if (blob && blob.size <= maxBytes)
                return new File([blob], `${file.name.replace(/\.[^.]*$/, "")}.jpg`, {
                    type: "image/jpeg"
                });
        }
        return null;
    } finally {
        bitmap.close();
    }
}
