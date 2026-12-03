/**
 * A chat picture's preview, made once and kept (BUG-0236).
 *
 * Drawn through the same cache and the same bounded drawing queue as Drive's
 * grid (`thumbnailFor`), so an original is read at most once and a conversation
 * of photographs opened by many people at once never has more than a few being
 * drawn. The route has already decided the reader may see the file; this only
 * decides whether a smaller copy can stand in for it. Null means "serve the
 * original": a type a preview would spoil, a file borrowed from somebody's
 * Drive, one past the ceiling, or one that could not be read or drawn.
 */

import { createHash } from "node:crypto";
import { readStored } from "./attachments";
import { thumbnailFor, withinCeiling } from "@/lib/drive-thumbnail";
import { PREVIEW_EDGE, previewableType } from "./picture-preview";

/** The name a preview is kept under: the attachment never changes, so its id is its identity. */
export function previewKey(attachmentId: string): string {
    // Joined rather than a template: the edge is a constant, and a compiler that
    // folds it into the text turns "\0" followed by "960" into an octal escape,
    // which a template string does not allow - the production build refused it.
    return createHash("sha256")
        .update(["chat-attachment", attachmentId, String(PREVIEW_EDGE)].join("\u0000"))
        .digest("hex");
}

export async function attachmentPreview(
    attachmentId: string,
    file: {
        readonly contentType: string;
        readonly connectionId: string | null;
        readonly path: string;
        readonly size: bigint;
        readonly borrowed: boolean;
    }
): Promise<Buffer | null> {
    if (file.borrowed || !previewableType(file.contentType) || !withinCeiling("image", file.size)) return null;
    try {
        return await thumbnailFor(
            "image",
            previewKey(attachmentId),
            async () => {
                const bytes = await readStored(file.connectionId, file.path, `attachment ${attachmentId}`);
                // Thrown, not kept as "cannot be drawn": a storage that did not
                // answer says nothing about the file, and the next ask tries again.
                if (!bytes) throw new Error(`attachment ${attachmentId} could not be read`);
                return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            },
            PREVIEW_EDGE
        );
    } catch {
        return null;
    }
}
