/** What a TV page can draw. Safe for both the screens and the server. */

import type { ShowMedia } from "./shows";
import type { CastSource } from "@/lib/cast/grant";

/** What a screen can offer to send: something a cast reads, or a presentation made here. */
export type ShowableSource = CastSource | { readonly kind: "office"; readonly documentId: string };

/** PowerPoint's file types: a deck, a slide show, a template and their macro forms. */
const PRESENTATION = /^application\/vnd\.(openxmlformats-officedocument\.presentationml\.|ms-powerpoint\..*macroenabled)/;

/** The kind of picture for a type, or null. SVG is left out: it can carry script. */
export function showMedia(mime: string): ShowMedia | null {
    const essence = mime.split(";")[0]!.trim().toLowerCase();
    if (essence === "application/pdf") return "pdf";
    if (essence === "image/svg+xml") return null;
    if (PRESENTATION.test(essence)) return "slides";
    const family = essence.split("/")[0];
    return family === "image" || family === "video" || family === "audio" ? family : null;
}

/** A Polaris TV in the cast list: this prefix and the TV key's id. */
export const TV_PREFIX = "polaris:";
