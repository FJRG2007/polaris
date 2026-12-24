/**
 * The picture a conversation draws, as against the one somebody opens.
 *
 * A bubble is at most 320 CSS pixels wide (`PICTURE_BOX` in the message list),
 * and a phone photograph is twelve megapixels and several megabytes. Drawn from
 * the original, every picture in a conversation was downloaded whole and decoded
 * into some forty-eight megabytes of bitmap each, on the phone that could least
 * afford it - scrolling a conversation of photographs stuttered while each one
 * was decoded, and the tab was the first thing the system killed (BUG-0236).
 *
 * So a bubble and a tile ask for a copy sized to the screen they are drawn on,
 * and the viewer, the download and the offline copy keep the original. Pure, so
 * the browser and the route make the same decision.
 */

/**
 * The longest side of a preview: the widest bubble at three device pixels per
 * CSS pixel, so even a dense phone screen draws real pixels rather than a
 * stretched copy.
 */
export const PREVIEW_EDGE = 960;

/** Under this a file is already as light as its preview would be. */
const PREVIEW_FLOOR_BYTES = 200 * 1024;

/**
 * The formats a preview is made from. GIF and WebP are left out on purpose: either
 * may be animated, and a preview is one still frame - a moving picture would stop
 * moving. SVG is a drawing, already as small as it gets.
 */
const PREVIEWABLE = new Set(["image/jpeg", "image/png", "image/avif"]);

/** Whether a preview may be drawn from this type at all. The route's half of the rule. */
export function previewableType(contentType: string): boolean {
    return PREVIEWABLE.has((contentType.split(";")[0] ?? "").trim().toLowerCase());
}

/**
 * Whether a bubble should ask for the preview rather than the original. Not for a
 * sealed file - its clear bytes only exist on this device - nor for one borrowed
 * from somebody's Drive, which its owner may change under a preview kept by its
 * id; and not for one that is already small: in bytes, or in pixels when the
 * sender measured it.
 */
export function wantsPreview(file: {
    readonly contentType: string;
    readonly size: number;
    readonly sealed?: boolean;
    readonly borrowed?: boolean;
    readonly width?: number | null;
    readonly height?: number | null;
}): boolean {
    if (file.sealed || file.borrowed || !previewableType(file.contentType)) return false;
    if (file.size > 0 && file.size <= PREVIEW_FLOOR_BYTES) return false;
    if (file.width && file.height && Math.max(file.width, file.height) <= PREVIEW_EDGE) return false;
    return true;
}

/** The address of an attachment's preview. */
export function previewUrl(attachmentId: string): string {
    return `/api/chat/attachments/${attachmentId}?preview=1`;
}
