/**
 * What a saved still or clip is called on the reader's disk: camera, date, time.
 *
 * "9f3c...-1.mp4" is a file nobody can find again; "front-door-2026-12-21-03-12-09.mp4"
 * is one they can. Pure, so the name is a test.
 */

function slug(name: string): string {
    const cleaned = name
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return cleaned.slice(0, 40) || "camera";
}

/** `camera-YYYY-MM-DD-HH-mm-ss.ext`, in UTC so the same moment is named the same
 *  on every device. */
export function footageFileName(cameraName: string, at: Date, extension: "jpg" | "mp4"): string {
    const stamp = at.toISOString().slice(0, 19).replace(/[T:]/g, "-");
    return `${slug(cameraName)}-${stamp}.${extension}`;
}

/** A `Content-Disposition` value that survives any camera name. */
export function attachment(fileName: string): string {
    return `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")}"`;
}
