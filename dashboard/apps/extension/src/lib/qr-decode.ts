/** The extension's QR readers: its own decoder, and a fetch with its own reach. */

import jsQR from "jsqr";
import * as qr from "@polaris/ui/qr-input";

const FETCH_MS = 5000;

export const qrReaders: qr.QrReaders = {
    decode: (picture) =>
        qr.decodePicture(
            picture,
            (pixels, width, height) =>
                jsQR(pixels, width, height, { inversionAttempts: "attemptBoth" })?.data ?? null
        ),
    // No cookies and no referrer: the picture is all that is wanted.
    fetchPicture: async (url) => {
        if (!/^https?:/i.test(url)) throw new Error("not an address");
        const reply = await fetch(url, {
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(FETCH_MS)
        });
        if (!reply.ok || Number(reply.headers.get("content-length") ?? 0) > qr.PICTURE_BYTES_MOST) {
            throw new Error("refused");
        }
        return reply.blob();
    }
};
