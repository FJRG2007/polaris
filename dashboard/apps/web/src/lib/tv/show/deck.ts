/**
 * The slides of what is on a TV, built from the file or the document the sender
 * can read - on every request, so it never outlives their access.
 *
 * Server-only.
 */

import type { Show } from "./shows";
import { showMediaResponse } from "./service";
import { readOfficeDeck } from "./office-deck";
import type { ShowDeck } from "./deck-types";
import { readCappedBody } from "@/lib/request-body";
import { renderPptxDeck } from "@/lib/office/pptx-deck";

/** As much presentation as the viewer takes (`/api/drive/slides`). */
const MOST_BYTES = 80 * 1024 * 1024;

async function fileDeck(show: Show): Promise<ShowDeck | null> {
    const file = await showMediaResponse(show, new Request("http://polaris.invalid/"));
    if (!file.ok || !file.body) return null;
    const bytes = await readCappedBody(
        new Request("http://polaris.invalid/", {
            method: "POST",
            body: file.body,
            duplex: "half"
        } as RequestInit),
        MOST_BYTES
    );
    if (!bytes || bytes.byteLength === 0) return null;
    try {
        const drawn = await renderPptxDeck(bytes);
        return { type: "pptx", slides: drawn.slides, notes: drawn.notes };
    } catch {
        return null;
    }
}

/** Null when this show is not a presentation or can no longer be read. */
export async function showDeck(show: Show, options: { notes: boolean }): Promise<ShowDeck | null> {
    if (show.content.kind !== "file" || show.content.media !== "slides") return null;
    const source = show.content.source;
    const built =
        source.kind === "office"
            ? ((await readOfficeDeck(show.userId, source.documentId))?.deck ?? null)
            : await fileDeck(show);
    if (!built || options.notes) return built;
    const { notes: _notes, ...bare } = built;
    return bare;
}
