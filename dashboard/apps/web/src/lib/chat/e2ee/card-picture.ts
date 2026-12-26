/**
 * A sealed link card's picture: the card's cover made small and carried inside
 * the seal (docs/chat-e2ee-mls.md, "Sealed link cards"), so readers draw it
 * without asking the server about the message. Made by the sender's page only,
 * which has already told the server about the link to have its card.
 */

/** The longest side of the sealed picture, in pixels. */
const MAX_EDGE = 480;
/** The longest sealed picture, as a data URL: well inside what a sealed message holds. */
export const MAX_CARD_PICTURE_CHARS = 90_000;
/** A whole `data:` address of a JPEG, and nothing that could name another one. */
export const CARD_PICTURE_PATTERN = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

/** The picture of one stored card as a small JPEG data URL; null when there is none to be had. */
export async function cardPicture(previewId: string, signal: AbortSignal): Promise<string | null> {
    try {
        const response = await fetch(`/api/chat/links/${encodeURIComponent(previewId)}/image`, { signal });
        if (!response.ok) return null;
        const bitmap = await createImageBitmap(await response.blob());
        const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        context?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        if (!context) return null;
        const picture = canvas.toDataURL("image/jpeg", 0.72);
        return picture.length <= MAX_CARD_PICTURE_CHARS && CARD_PICTURE_PATTERN.test(picture) ? picture : null;
    } catch {
        return null;
    }
}
