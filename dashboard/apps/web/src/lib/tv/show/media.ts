/** What a TV page can draw. Safe for both the screens and the server. */

import type { ShowMedia } from "./shows";

/** The kind of picture for a type, or null. SVG is left out: it can carry script. */
export function showMedia(mime: string): ShowMedia | null {
    const essence = mime.split(";")[0]!.trim().toLowerCase();
    if (essence === "application/pdf") return "pdf";
    if (essence === "image/svg+xml") return null;
    const family = essence.split("/")[0];
    return family === "image" || family === "video" || family === "audio" ? family : null;
}

/** A Polaris TV in the cast list: this prefix and the TV key's id. */
export const TV_PREFIX = "polaris:";
