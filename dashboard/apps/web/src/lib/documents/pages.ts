/**
 * Turning a document's bytes into something an engine reads: a PDF's own
 * text, the first page of a scanned PDF drawn as a picture, and a photo made
 * upright and small enough to send.
 *
 * Everything happens in memory; nothing is written anywhere.
 *
 * Server-only.
 */

import { pdfAssets } from "@/lib/drive-thumbnail";

/** Below this many characters a PDF's text layer is a scanner's stray marks, not a document. */
export const MIN_TEXT_LAYER_CHARS = 60;

/** Most pixels a picture may declare before anything is decoded: refuses a decode bomb. */
const MAX_PIXELS = 60_000_000;
/** Keeps printed digits crisp; below about 70 a thermal ticket loses thin strokes. */
const JPEG_QUALITY = 82;

/** A PDF's own text, or an empty string when it has none or cannot be opened. */
export async function pdfTextLayer(bytes: Uint8Array): Promise<string> {
    try {
        const parse = await import("@polaris/file-parse");
        return (await parse.pdfToText(bytes)).trim();
    } catch {
        // Encrypted or damaged: the first page is still tried as a picture.
        return "";
    }
}

/**
 * The first page of a PDF drawn onto white, the long edge at `edge` pixels,
 * for a scan with no text layer. Null when the page cannot be drawn.
 */
export async function renderFirstPage(bytes: Uint8Array, edge: number): Promise<Uint8Array | null> {
    const [pdf, canvasKit, { default: sharp }] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("@napi-rs/canvas"),
        import("sharp")
    ]);
    const opening = pdf.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, ...pdfAssets() });
    try {
        const document = await opening.promise;
        const page = await document.getPage(1);
        const unscaled = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, edge / Math.max(unscaled.width, unscaled.height)) });
        const canvas = canvasKit.createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
        const context = canvas.getContext("2d");
        // A PDF page has no background; drawn onto transparency its text vanishes.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context as unknown as CanvasRenderingContext2D, viewport } as never).promise;
        return new Uint8Array(await sharp(canvas.toBuffer("image/png")).jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer());
    } catch {
        return null;
    } finally {
        await opening.destroy().catch(() => undefined);
    }
}

/**
 * A photo made ready for a vision model, ported from the owner's own receipt reader's image
 * step: the EXIF orientation applied (a phone writes the rotation into a tag,
 * so a portrait ticket arrives sideways), the long edge capped, flattened onto
 * white (a transparent scan is otherwise black on black), JPEG.
 * @returns The JPEG, or null when the bytes are not a picture that can be decoded.
 */
export async function preparePhoto(bytes: Uint8Array, edge: number): Promise<Uint8Array | null> {
    const { default: sharp } = await import("sharp");
    try {
        const pipeline = sharp(bytes, { failOn: "error", limitInputPixels: MAX_PIXELS, animated: false });
        const metadata = await pipeline.metadata();
        if (!metadata.width || !metadata.height) return null;
        const jpeg = await pipeline
            .rotate()
            .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
            .flatten({ background: "#ffffff" })
            .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
            .toBuffer();
        return new Uint8Array(jpeg);
    } catch {
        return null;
    }
}
