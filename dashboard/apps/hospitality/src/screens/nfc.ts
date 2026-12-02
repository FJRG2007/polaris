"use client";

/**
 * Web NFC: an NFC tag (a card, a key fob, a sticker) held to an Android phone
 * or tablet running Chrome, read for its serial number. The time clock uses it
 * in place of typing a PIN. Only Chrome on Android has `NDEFReader`; anywhere
 * else nothing here is offered, so no screen shows a button that cannot work.
 */

interface ReadingEvent extends Event {
    readonly serialNumber: string;
}

interface NdefReader extends EventTarget {
    scan(options?: { signal?: AbortSignal }): Promise<void>;
}

type NdefReaderClass = new () => NdefReader;

function readerClass(): NdefReaderClass | null {
    if (typeof window === "undefined") return null;
    const found = (window as Window & { NDEFReader?: NdefReaderClass }).NDEFReader;
    return typeof found === "function" ? found : null;
}

/** Whether this browser can read a tag at all. */
export function nfcAvailable(): boolean {
    return readerClass() !== null;
}

/**
 * Waits for one tag and answers its serial number. Rejects when the reader
 * cannot start (permission refused, NFC switched off), the tag has no serial,
 * or `signal` is aborted.
 */
export async function readTagSerial(signal: AbortSignal): Promise<string> {
    const Reader = readerClass();
    if (!Reader) throw new Error("nfc");
    const reader = new Reader();
    await reader.scan({ signal });
    return new Promise<string>((resolve, reject) => {
        const stop = () => reject(new DOMException("aborted", "AbortError"));
        signal.addEventListener("abort", stop, { once: true });
        reader.addEventListener("reading", (event) => {
            signal.removeEventListener("abort", stop);
            const serial = (event as ReadingEvent).serialNumber;
            if (serial) resolve(serial);
            else reject(new Error("nfc"));
        }, { once: true });
        reader.addEventListener("readingerror", () => reject(new Error("nfc")), { once: true });
    });
}
