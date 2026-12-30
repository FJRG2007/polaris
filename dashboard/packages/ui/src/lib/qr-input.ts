/**
 * What somebody hands a QR field: a picture file, a picture dragged straight off
 * another page, a pasted screenshot or the link written out.
 *
 * One reader for every field that takes a QR, in the dashboard and in the
 * extension, so dropping and pasting behave the same everywhere. Nothing is
 * uploaded: a picture is read where it was dropped. Fetching a picture that only
 * arrived as an address, and reading its pixels, are the caller's to supply.
 */

/** The largest picture read, and the longest address or text looked at. */
export const PICTURE_BYTES_MOST = 8 * 1024 * 1024;
const TEXT_MOST = 2 * PICTURE_BYTES_MOST;

/** A picture is decoded from a copy no wider or taller than this. */
const MAX_SIDE = 1600;

/** White around the picture: a code cropped to its edge is not found without it. */
const QUIET = 24;

export interface QrDrop {
    readonly files: readonly Blob[];
    /** Addresses of pictures: the `<img>` dragged, or a link to one. */
    readonly urls: readonly string[];
    readonly text: string;
}

export type QrFailure = "empty" | "unreachable" | "notPicture" | "noCode" | "wrongCode";

export type QrRead =
    | { readonly ok: true; readonly value: string }
    | { readonly ok: false; readonly reason: QrFailure };

export interface QrReaders {
    /** What the QR in a picture says, or null. Throws on something that is not a picture. */
    decode(picture: Blob): Promise<string | null>;
    /** The picture at an http(s) address. Throws when it cannot be had. */
    fetchPicture(url: string): Promise<Blob>;
}

/** What a drop or a paste is carrying. */
export function readDropData(data: DataTransfer | null): QrDrop {
    if (!data) return { files: [], urls: [], text: "" };
    const files = [...(data.files ?? [])].filter((file) => file.type.startsWith("image/"));
    const get = (type: string): string => (data.getData(type) ?? "").slice(0, TEXT_MOST);
    const urls: string[] = [];
    const html = get("text/html");
    if (html) {
        // Parsed into an inert document: nothing in it loads or runs.
        const parsed = new DOMParser().parseFromString(html, "text/html");
        for (const img of parsed.querySelectorAll("img[src]")) urls.push(img.getAttribute("src")!);
    }
    for (const line of get("text/uri-list").split(/\r?\n/)) {
        if (line && !line.startsWith("#")) urls.push(line.trim());
    }
    const text = get("text/plain").trim();
    if (/^(data:image\/|https?:\/\/)\S+$/i.test(text)) urls.push(text);
    return {
        files,
        urls: [...new Set(urls)].filter((url) => /^(data:image\/|https?:)/i.test(url)),
        text
    };
}

/** Whether a drop or paste holds anything this reader would try. */
export function holdsQrInput(drop: QrDrop, accepts: (value: string) => boolean): boolean {
    return drop.files.length > 0 || drop.urls.length > 0 || accepts(drop.text);
}

/** A `data:` picture as bytes, without a request a page's policy could refuse. */
export function dataUriBlob(uri: string): Blob | null {
    const match = /^data:(image\/[\w.+-]+)((?:;[^;,]*)*),(.*)$/is.exec(uri);
    if (!match) return null;
    const [, type, parameters, body] = match;
    try {
        if (!/;base64/i.test(parameters!)) return new Blob([decodeURIComponent(body!)], { type });
        const raw = atob(body!.replace(/\s/g, ""));
        return new Blob([Uint8Array.from(raw, (character) => character.charCodeAt(0))], { type });
    } catch {
        return null;
    }
}

/** The further along a source got, the more its failure says. */
const RANK: Record<QrFailure, number> = {
    empty: 0,
    unreachable: 1,
    notPicture: 2,
    noCode: 3,
    wrongCode: 4
};

/**
 * The value a drop or paste amounts to: the text itself when it already is one,
 * otherwise whatever the first readable QR in it says.
 */
export async function readQr(
    drop: QrDrop,
    accepts: (value: string) => boolean,
    readers: QrReaders
): Promise<QrRead> {
    if (accepts(drop.text)) return { ok: true, value: drop.text };
    let failure: QrFailure = "empty";
    const failed = (reason: QrFailure): void => {
        if (RANK[reason] > RANK[failure]) failure = reason;
    };
    for (const source of [...drop.files, ...drop.urls]) {
        let picture: Blob | null;
        if (typeof source !== "string") picture = source;
        else if (source.startsWith("data:")) picture = dataUriBlob(source);
        else picture = await readers.fetchPicture(source).catch(() => null);
        if (!picture) {
            failed(typeof source === "string" && !source.startsWith("data:") ? "unreachable" : "notPicture");
            continue;
        }
        if (picture.size > PICTURE_BYTES_MOST) {
            failed("notPicture");
            continue;
        }
        try {
            const value = await readers.decode(picture);
            if (value === null) failed("noCode");
            else if (accepts(value)) return { ok: true, value };
            else failed("wrongCode");
        } catch {
            failed("notPicture");
        }
    }
    return { ok: false, reason: failure };
}

type Scan = (pixels: Uint8ClampedArray, width: number, height: number) => string | null;

interface Drawable {
    readonly source: CanvasImageSource;
    readonly width: number;
    readonly height: number;
}

/** An SVG has to be drawn by the document; `createImageBitmap` refuses one. */
async function drawableOf(picture: Blob): Promise<Drawable> {
    if (picture.type !== "image/svg+xml" || typeof Image === "undefined") {
        const bitmap = await createImageBitmap(picture);
        return { source: bitmap, width: bitmap.width, height: bitmap.height };
    }
    const address = URL.createObjectURL(picture);
    try {
        const image = new Image();
        image.src = address;
        await image.decode();
        return {
            source: image,
            width: image.naturalWidth || 512,
            height: image.naturalHeight || 512
        };
    } finally {
        URL.revokeObjectURL(address);
    }
}

/** Draw a picture on white and hand its pixels to the QR decoder. */
export async function decodePicture(picture: Blob, scan: Scan): Promise<string | null> {
    const { source, width, height } = await drawableOf(picture);
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const wide = Math.max(1, Math.round(width * scale));
    const tall = Math.max(1, Math.round(height * scale));
    // A worker has no document; a page may have no OffscreenCanvas.
    const canvas =
        typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(wide + QUIET * 2, tall + QUIET * 2)
            : Object.assign(document.createElement("canvas"), {
                  width: wide + QUIET * 2,
                  height: tall + QUIET * 2
              });
    const context = canvas.getContext("2d", {
        willReadFrequently: true
    }) as CanvasRenderingContext2D | null;
    if (!context) throw new Error("no canvas");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, QUIET, QUIET, wide, tall);
    const frame = context.getImageData(0, 0, canvas.width, canvas.height);
    return scan(frame.data, frame.width, frame.height);
}
