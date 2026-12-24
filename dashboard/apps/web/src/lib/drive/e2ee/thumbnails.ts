/**
 * Thumbnails of encrypted Drive files (docs/drive-e2ee-proposal.md 3.5), made
 * on the uploading device and sealed before they leave it.
 *
 *     TK      = HKDF(CK, "thumb")              (chat-crypto `thumbnailKey`)
 *     framed  = uint32_be(len(webp)) || webp
 *     sealed  = drive content format (key commitment, 64 KiB STREAM chunks,
 *               Padme padding) under TK, bound to (node, version)
 *
 * The thumbnail opens exactly where its file does, a thumbnail moved to
 * another node or version does not open, and the padding hides its exact
 * size. The length prefix is framing only: the WebP is cut from the zeros the
 * padding adds.
 */

import { fromText } from "@/lib/chat/e2ee/base64url";
import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import * as content from "@polaris/chat-crypto/drive-content";

/** The longer side of a thumbnail, in pixels. */
export const THUMBNAIL_PX = 256;
/** Pictures past this size are not decoded for a thumbnail: the upload matters more than its preview. */
const SOURCE_MAX_BYTES = 64 * 1024 * 1024;
/** Kinds a browser decodes into a bitmap; vector images are left out, since they can carry scripts. */
const PICTURE = /^image\/(png|jpeg|webp|gif|avif|bmp)$/i;

/** Whether a file is a picture this device can make a thumbnail of. */
export function thumbnailable(mimeType: string | null | undefined): boolean {
    return typeof mimeType === "string" && PICTURE.test(mimeType);
}

/** A WebP of the picture, at most 256 px on its longer side; null where this browser cannot draw it. */
export async function makeThumbnail(file: Blob): Promise<Uint8Array | null> {
    if (
        !thumbnailable(file.type) ||
        file.size > SOURCE_MAX_BYTES ||
        typeof createImageBitmap !== "function" ||
        typeof OffscreenCanvas !== "function"
    )
        return null;
    let bitmap: ImageBitmap | null = null;
    try {
        bitmap = await createImageBitmap(file);
        const scale = Math.min(1, THUMBNAIL_PX / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.drawImage(bitmap, 0, 0, width, height);
        const webp = await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
        // A browser that cannot write WebP answers PNG; either is a picture the row can draw.
        return new Uint8Array(await webp.arrayBuffer());
    } catch {
        return null;
    } finally {
        bitmap?.close();
    }
}

/** Seal a thumbnail under the key derived from the file's content key. */
export async function sealThumbnail(
    contentKey: Uint8Array,
    binding: content.ContentBinding,
    picture: Uint8Array
): Promise<Uint8Array> {
    const framed = new Uint8Array(4 + picture.length);
    new DataView(framed.buffer).setUint32(0, picture.length);
    framed.set(picture, 4);
    const thumbKey = await content.thumbnailKey(contentKey);
    try {
        return await content.sealContent(thumbKey, binding, framed, true);
    } finally {
        thumbKey.fill(0);
    }
}

/** Open a sealed thumbnail with the content key; throws for one that does not open or is malformed. */
export async function openThumbnail(
    contentKey: Uint8Array,
    binding: content.ContentBinding,
    sealed: Uint8Array
): Promise<Uint8Array> {
    const thumbKey = await content.thumbnailKey(contentKey);
    try {
        const opener = await content.createContentOpener(
            thumbKey,
            binding,
            sealed.subarray(0, content.CONTENT_HEADER_BYTES),
            sealed.length
        );
        const padded = await opener.open(0, sealed.subarray(content.CONTENT_HEADER_BYTES));
        if (padded.length < 4) throw new content.ContentOpenError();
        const length = new DataView(padded.buffer, padded.byteOffset).getUint32(0);
        if (length > padded.length - 4) throw new content.ContentOpenError();
        return padded.slice(4, 4 + length);
    } finally {
        thumbKey.fill(0);
    }
}

/** The thumbnail of a listed file, opened with its folder's key; null when it has none or it does not open. */
export async function openEntryThumbnail(
    parentKey: Uint8Array,
    entry: {
        id: string;
        node: { versionId: string | null; wrappedKey: string; keyVersion: number };
    },
    sealedText: string
): Promise<Uint8Array | null> {
    const versionId = entry.node.versionId;
    if (!versionId) return null;
    let contentKey: Uint8Array | null = null;
    try {
        contentKey = await driveKeys.unwrapContentKey(parentKey, fromText(entry.node.wrappedKey), {
            nodeId: entry.id,
            versionId,
            keyVersion: entry.node.keyVersion
        });
        return await openThumbnail(
            contentKey,
            { nodeId: entry.id, versionId },
            fromText(sealedText)
        );
    } catch {
        return null;
    } finally {
        contentKey?.fill(0);
    }
}
