/**
 * Dropping and pasting onto a field that takes a QR: the dashboard's side of the
 * shared reader (`@polaris/ui/qr-input`), with this browser's decoder.
 */

import * as qr from "@polaris/ui/qr-input";
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";

/** The browser's own barcode reader, where it has one (Chrome, Edge, recent
 *  Safari). Faster and better with a small or tilted code than the script
 *  decoder, which stays as the fallback everywhere else. */
interface NativeDetector {
    detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]>;
}

export function nativeDetector(): NativeDetector | null {
    const Detector = (
        window as unknown as {
            BarcodeDetector?: new (options: { formats: string[] }) => NativeDetector;
        }
    ).BarcodeDetector;
    if (!Detector) return null;
    try {
        return new Detector({ formats: ["qr_code"] });
    } catch {
        return null;
    }
}

export const qrReaders: qr.QrReaders = {
    async decode(picture) {
        const native = await nativeDetector()
            ?.detect(await createImageBitmap(picture))
            .then((codes) => codes[0]?.rawValue)
            .catch(() => undefined);
        if (native) return native;
        const { default: jsQR } = await import("jsqr");
        // Both ways round: a screenshot may be of a dark-mode page.
        return qr.decodePicture(
            picture,
            (pixels, width, height) =>
                jsQR(pixels, width, height, { inversionAttempts: "attemptBoth" })?.data ?? null
        );
    },
    // Another site may refuse to hand its picture over; that is said, not worked around
    // through the server, which must never see the picture.
    async fetchPicture(url) {
        const reply = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
        if (!reply.ok) throw new Error("refused");
        return reply.blob();
    }
};

export interface QrDropTarget {
    /** Something is being dragged over the field. */
    readonly over: boolean;
    readonly handlers: {
        onDragOver(event: DragEvent): void;
        onDragLeave(event: DragEvent): void;
        onDrop(event: DragEvent): void;
        onPaste(event: ClipboardEvent): void;
    };
}

/**
 * Make an element take a dropped or pasted QR.
 *
 * `take` gets what the drop or paste carried; plain text that is not for us is
 * left to the input it was dropped on.
 */
export function useQrDrop(
    accepts: (text: string) => boolean,
    take: (drop: qr.QrDrop) => void
): QrDropTarget {
    const [over, setOver] = useState(false);
    const latest = useRef({ accepts, take });
    latest.current = { accepts, take };

    const handle = (event: { preventDefault(): void }, data: DataTransfer | null): void => {
        const drop = qr.readDropData(data);
        const holds = qr.holdsQrInput(drop, latest.current.accepts);
        // A file left to the browser would be opened in place of the page.
        if (holds || (data?.files.length ?? 0) > 0) event.preventDefault();
        else return;
        latest.current.take(drop);
    };

    return {
        over,
        handlers: {
            onDragOver(event) {
                const types = event.dataTransfer.types;
                if (!["Files", "text/uri-list", "text/html"].some((type) => types.includes(type))) {
                    return;
                }
                event.preventDefault();
                setOver(true);
            },
            onDragLeave(event) {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setOver(false);
                }
            },
            onDrop(event) {
                setOver(false);
                handle(event, event.dataTransfer);
            },
            onPaste(event) {
                const data = event.clipboardData;
                // Pasted text belongs to whatever box the cursor is in.
                if ([...data.files].some((file) => file.type.startsWith("image/"))) {
                    handle(event, data);
                }
            }
        }
    };
}
