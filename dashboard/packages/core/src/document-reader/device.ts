/**
 * Reading a picture on the person's own device, in the browser: the Shape
 * Detection API's text detector (wicg.github.io/shape-detection-api/text.html)
 * where the browser has one. Nothing leaves the device.
 *
 * Typed against `globalThis` rather than the DOM library, so the module loads
 * in a server bundle too and simply reports that no detector is there.
 */

import { buildRead, fromTextDetector, type DetectedText } from "./lines.js";
import type { DocumentRead } from "./types.js";

interface TextDetectorApi {
    detect(source: unknown): Promise<DetectedText[]>;
}

type TextDetectorClass = new () => TextDetectorApi;

interface Bitmap {
    width: number;
    height: number;
    close(): void;
}

function textDetector(): TextDetectorClass | null {
    const api = (globalThis as { TextDetector?: unknown }).TextDetector;
    return typeof api === "function" ? (api as TextDetectorClass) : null;
}

/** Whether this browser can read text in a picture by itself. */
export function hasDeviceReader(): boolean {
    return textDetector() !== null && typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap === "function";
}

/**
 * The lines of text in a picture, read on this device.
 * @param image - The picture (a Blob, an image element, a canvas, a video frame).
 * @returns The read, or null when this device has no reader or it could not run
 *          here - the caller then asks the next engine.
 */
export async function readOnDevice(image: unknown): Promise<DocumentRead | null> {
    const Detector = textDetector();
    const createBitmap = (globalThis as { createImageBitmap?: (source: unknown) => Promise<Bitmap> }).createImageBitmap;
    if (!Detector || !createBitmap) return null;
    try {
        const bitmap = await createBitmap(image);
        const { width, height } = bitmap;
        try {
            const found = await new Detector().detect(bitmap);
            return buildRead(fromTextDetector(found, width, height), "device");
        } finally {
            bitmap.close();
        }
    } catch {
        // The detector exists but cannot run on this platform.
        return null;
    }
}
