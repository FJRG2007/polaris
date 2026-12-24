"use client";

/**
 * Reading a QR code in the browser: the camera, a pasted screenshot or a chosen
 * picture. First written for the vault, reading the QR a site shows when it
 * turns on two-factor; the chat's safety number check reads with it too.
 *
 * That square is an `otpauth://` link, and typing the secret under it by hand is
 * thirty-two characters of base32 with no word breaks - which is why people take
 * a screenshot of it and then have nowhere to put the screenshot. So both ways
 * in are here: point the camera at the screen it is on, or hand over the picture
 * that was already taken.
 *
 * It happens entirely in this tab. The frames never leave the browser, the
 * picture is never uploaded, and what comes out goes straight into a field that
 * is encrypted before it is stored - which is the only way a scanner belongs in
 * a vault whose server is not supposed to be able to read anything.
 *
 * The camera needs a secure address, which is the one failure worth naming
 * rather than reporting as "could not start": a browser on plain http refuses it
 * and says nothing an operator could act on.
 */

import { useEffect, useRef, useState } from "react";
import { Camera, ImageUp, Loader2 } from "lucide-react";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from "@polaris/ui";

/** How often a frame is read. Fast enough to feel immediate, slow enough that
 *  the decode is not competing with the camera for the same thread. */
const SCAN_INTERVAL_MS = 220;

/** A ceiling on the picture handed in. A QR is a few hundred pixels; anything
 *  larger is decoded from a scaled copy rather than at full size, because a
 *  12-megapixel photograph is a second of work per attempt. */
const MAX_SIDE = 1600;

/** The browser's own barcode reader, where it has one (Chrome, Edge, recent
 *  Safari). Faster and better with a small or tilted code than the script
 *  decoder, which stays as the fallback everywhere else. */
interface NativeDetector {
    detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]>;
}

function nativeDetector(): NativeDetector | null {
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

/** The dialog's words, in the caller's namespace. */
export interface QrScanCopy {
    readonly title: string;
    readonly intro: string;
    readonly start: string;
    readonly stop: string;
    readonly upload: string;
    readonly noCamera: string;
    /** The camera was refused by the person or the browser's settings; falls
     *  back to `noCamera` when a caller has no separate sentence for it. */
    readonly denied?: string;
    readonly notFound: string;
    readonly notPicture: string;
}

/**
 * The scanner in a dialog of its own. A screen that is itself a dialog (or sits
 * in one) shows `QrScanPanel` in place of its own content instead, so only one
 * modal is ever open.
 */
export function QrScanDialog({
    open,
    copy,
    acceptsText,
    reject,
    onFound,
    onOpenChange
}: {
    open: boolean;
    copy: QrScanCopy;
    acceptsText: (text: string) => boolean;
    reject?: (value: string) => string | null;
    onFound: (value: string) => void;
    onOpenChange: (open: boolean) => void;
}) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{copy.title}</DialogTitle>
                </DialogHeader>
                <QrScanPanel open={open} copy={copy} acceptsText={acceptsText} reject={reject} onFound={onFound} onDone={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    );
}

/** The scanner itself: camera, pasted screenshot or chosen picture. */
export function QrScanPanel({
    open,
    copy,
    acceptsText,
    reject,
    onFound,
    onDone
}: {
    /** Whether the scanner is showing; the camera and the paste listener run only then. */
    open: boolean;
    copy: QrScanCopy;
    /** Whether pasted text is itself the value (a link offered beside the square). */
    acceptsText: (text: string) => boolean;
    /** A sentence when a code that was read is not the kind wanted. The scan
     *  goes on looking after one, so a wrong square in view does not end it. */
    reject?: (value: string) => string | null;
    /** What the code said, verbatim. The caller decides whether it is the kind
     *  of link it wanted. */
    onFound: (value: string) => void;
    /** Called once a code was read: the caller closes or swaps the scanner away. */
    onDone: () => void;
}) {
    const video = useRef<HTMLVideoElement>(null);
    const file = useRef<HTMLInputElement>(null);
    const [scanning, setScanning] = useState(false);
    const [reading, setReading] = useState(false);
    const [error, setError] = useState("");

    // The camera runs only while it is asked for, and its track is stopped on the
    // way out - a stream left open keeps the recording light on.
    useEffect(() => {
        if (!open || !scanning) return;
        const element = video.current;
        if (!element) return;
        let stream: MediaStream | null = null;
        let timer = 0;
        let live = true;

        const start = async () => {
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: "environment" }
                });
                if (!live) return;
                element.srcObject = stream;
                await element.play();
            } catch (failure) {
                if (!live) return;
                const name = failure instanceof DOMException ? failure.name : "";
                setScanning(false);
                setError(
                    name === "NotAllowedError" || name === "SecurityError"
                        ? (copy.denied ?? copy.noCamera)
                        : copy.noCamera
                );
                return;
            }

            const native = nativeDetector();
            const { default: jsQR } = await import("jsqr");
            if (!live) return;
            const canvas = document.createElement("canvas");
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) return;

            let busy = false;
            timer = window.setInterval(() => {
                if (busy || !element.videoWidth) return;
                busy = true;
                void (async () => {
                    try {
                        let value = "";
                        if (native) {
                            value = (await native.detect(element))[0]?.rawValue ?? "";
                        } else {
                            canvas.width = element.videoWidth;
                            canvas.height = element.videoHeight;
                            context.drawImage(element, 0, 0, canvas.width, canvas.height);
                            const frame = context.getImageData(0, 0, canvas.width, canvas.height);
                            value =
                                jsQR(frame.data, frame.width, frame.height, {
                                    inversionAttempts: "dontInvert"
                                })?.data ?? "";
                        }
                        if (!value || !live) return;
                        const refusal = reject?.(value) ?? null;
                        if (refusal) {
                            setError(refusal);
                            return;
                        }
                        window.clearInterval(timer);
                        live = false;
                        onFound(value);
                        onDone();
                    } catch {
                        // A frame that cannot be read is skipped; the next one is tried.
                    } finally {
                        busy = false;
                    }
                })();
            }, SCAN_INTERVAL_MS);
        };

        void start();
        return () => {
            live = false;
            window.clearInterval(timer);
            for (const track of stream?.getTracks() ?? []) track.stop();
        };
        // `onFound` and `onDone` are the caller's own closures and change
        // on its every render; restarting the camera for that would restart it
        // constantly.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, scanning]);

    // Nothing is left running once the dialog is shut, including on the path
    // where it is dismissed rather than answered.
    useEffect(() => {
        if (!open) {
            setScanning(false);
            setError("");
        }
    }, [open]);


    const readPicture = async (picture: File) => {
        setReading(true);
        setError("");
        try {
            const bitmap = await createImageBitmap(picture);
            const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) throw new Error("no canvas");
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close();
            const frame = context.getImageData(0, 0, canvas.width, canvas.height);
            const { default: jsQR } = await import("jsqr");
            // Both ways round here, unlike the camera: a screenshot may be of a
            // dark-mode page, where the code is light on dark and the ordinary
            // reading finds nothing.
            const value =
                (await nativeDetector()
                    ?.detect(canvas)
                    .then((codes) => codes[0]?.rawValue)
                    .catch(() => undefined)) ||
                jsQR(frame.data, frame.width, frame.height, {
                    inversionAttempts: "attemptBoth"
                })?.data;
            if (!value) {
                setError(copy.notFound);
                return;
            }
            const refusal = reject?.(value) ?? null;
            if (refusal) {
                setError(refusal);
                return;
            }
            onFound(value);
            onDone();
        } catch {
            setError(copy.notPicture);
        } finally {
            setReading(false);
        }
    };

    /**
     * Paste, because that is what somebody with a screenshot actually does.
     *
     * Taking a picture of the code and pressing Ctrl+V is one gesture; saving it
     * to a file, opening a chooser and finding it again is four. The listener is
     * on the window rather than on a field, since there is no field here to
     * paste into and nobody would think to look for one.
     *
     * Text is taken too: the same clipboard often holds the `otpauth://` link
     * itself, offered beside the square as "can't scan it?", and refusing that
     * because it is not a picture would be refusing the easier half of the same
     * gesture.
     */
    useEffect(() => {
        if (!open) return;
        const onPaste = (event: ClipboardEvent) => {
            const data = event.clipboardData;
            if (!data) return;
            const picture = [...data.files].find((entry) => entry.type.startsWith("image/"));
            if (picture) {
                event.preventDefault();
                void readPicture(picture);
                return;
            }
            const text = data.getData("text/plain").trim();
            if (text && acceptsText(text)) {
                event.preventDefault();
                onFound(text);
                onDone();
            }
        };
        window.addEventListener("paste", onPaste);
        return () => window.removeEventListener("paste", onPaste);
        // `onFound` and `onDone` are the caller's closures and change on
        // its every render; rebinding for that would be rebinding constantly.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    return (
        <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
                {copy.intro}
            </p>

            {scanning ? (
                <video
                    ref={video}
                    playsInline
                    muted
                    className="aspect-video w-full rounded-md border border-border bg-black object-cover"
                />
            ) : null}

            {error ? <p className="text-sm text-danger">{error}</p> : null}

            <div className="flex flex-wrap gap-2">
                <Button
                    type="button"
                    variant={scanning ? "secondary" : "primary"}
                    onClick={() => setScanning((was) => !was)}
                >
                    <Camera className="size-4 shrink-0" />
                    {scanning ? copy.stop : copy.start}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    disabled={reading}
                    onClick={() => file.current?.click()}
                >
                    {reading ? (
                        <Loader2 className="size-4 shrink-0 animate-spin" />
                    ) : (
                        <ImageUp className="size-4 shrink-0" />
                    )}
                    {copy.upload}
                </Button>
            </div>

            <input
                ref={file}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    const picture = event.target.files?.[0];
                    // Cleared first, so choosing the same file twice
                    // after a failure still counts as a change.
                    event.target.value = "";
                    if (picture) void readPicture(picture);
                }}
            />
        </div>
    );
}
