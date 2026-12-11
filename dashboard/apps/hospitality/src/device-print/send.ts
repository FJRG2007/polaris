/**
 * One ticket to one printer plugged into this device, whichever way it is
 * plugged in, and what this browser can reach at all.
 *
 * Two ways need no special hardware access. The print dialog (`system`)
 * prints a page on any printer the device has installed - AirPrint on an
 * iPad, a driver on a laptop - and is the one way an iPhone or iPad prints at
 * all, since Safari has no WebUSB, Web Serial or Web Bluetooth. The desktop
 * app (`desktop`) sends a ticket to a printer installed on the computer with
 * no dialog: the raw bytes, as QZ Tray and CUPS raw queues do, or a page for
 * the printer's own driver.
 */

import type { Pairing } from "./pairings";
import * as transports from "./transports";
import { decodePageJob, renderPage, renderPageDocument, type PageJob } from "@polaris/core/receipt-print";

/** The desktop app's printing bridge (`window.polarisDesktop.receiptPrinters`). */
export interface DesktopPrinters {
    list(): Promise<{ name: string; isDefault: boolean }[]>;
    raw(printer: string, base64: string): Promise<{ ok: boolean; error?: string }>;
    page(printer: string, html: string): Promise<{ ok: boolean; error?: string }>;
}

export interface Environment {
    readonly usb?: transports.UsbLike;
    readonly serial?: transports.SerialLike;
    readonly bluetooth?: transports.BluetoothLike;
    readonly desktop?: DesktopPrinters;
    /** Prints a page through the browser's own dialog. */
    readonly printPage?: (job: PageJob) => Promise<void>;
    readonly secure: boolean;
    readonly appleMobile: boolean;
}

type Navigatorish = { usb?: unknown; serial?: unknown; bluetooth?: unknown; userAgent?: string; platform?: string; maxTouchPoints?: number };

/** What this browser offers, read once from the real `navigator` and `window`. */
export function browserEnvironment(): Environment {
    if (typeof window === "undefined" || typeof navigator === "undefined") return { secure: false, appleMobile: false };
    const nav = navigator as unknown as Navigatorish;
    const ua = nav.userAgent ?? "";
    // iPadOS reports a Mac; a Mac has no touch points.
    const appleMobile = /iPhone|iPad|iPod/.test(ua) || (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1);
    const desktop = (window as { polarisDesktop?: { receiptPrinters?: DesktopPrinters } }).polarisDesktop?.receiptPrinters;
    return {
        usb: nav.usb as transports.UsbLike | undefined,
        serial: nav.serial as transports.SerialLike | undefined,
        bluetooth: nav.bluetooth as transports.BluetoothLike | undefined,
        desktop,
        printPage: dialogPrint,
        secure: window.isSecureContext,
        appleMobile
    };
}

export type Reach = "ok" | "insecure" | "browser" | "apple" | "desktopOnly";

/**
 * Whether this browser can reach a printer this way, and if not, why - so the
 * screen offers the way only where it works and says what would make it work.
 */
export function reach(transport: Pairing["transport"] | "lan", env: Environment): Reach {
    if (transport === "lan" || transport === "system") return "ok";
    if (transport === "desktop") return env.desktop ? "ok" : "desktopOnly";
    if (!env.secure) return "insecure";
    const present = transport === "usb" ? env.usb : transport === "serial" ? env.serial : env.bluetooth;
    if (present) return "ok";
    return env.appleMobile ? "apple" : "browser";
}

function base64(bytes: Uint8Array): string {
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
    return out;
}

/**
 * Prints a page through the browser's dialog: the ticket is put in the page
 * behind a print-only stylesheet that hides everything else, so it works the
 * same in Safari on an iPad as in Chrome, with no pop-up to be blocked.
 */
export function dialogPrint(job: PageJob, doc: Document = document, win: Pick<Window, "print" | "addEventListener" | "removeEventListener"> = window): Promise<void> {
    const { html, css } = renderPage(job);
    const root = doc.createElement("div");
    root.id = "polaris-print-root";
    root.setAttribute("aria-hidden", "true");
    root.innerHTML = html;
    const style = doc.createElement("style");
    style.textContent = `#polaris-print-root{display:none}@media print{body>*:not(#polaris-print-root){display:none!important}#polaris-print-root{display:block}}${css}`;
    doc.head.appendChild(style);
    doc.body.appendChild(root);
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            win.removeEventListener("afterprint", finish);
            root.remove();
            style.remove();
            resolve();
        };
        win.addEventListener("afterprint", finish);
        try {
            win.print();
        } finally {
            // Chrome and Firefox block in print() until the dialog closes; Safari returns at once and fires afterprint later.
            setTimeout(finish, 60_000);
        }
    });
}

async function desktopSend(desktop: DesktopPrinters | undefined, printer: string, bytes: Uint8Array): Promise<void> {
    if (!desktop) throw new transports.SendFailure("not-sent", "unsupported");
    const page = decodePageJob(bytes);
    const answer = page ? await desktop.page(printer, renderPageDocument(page, "Polaris")) : await desktop.raw(printer, base64(bytes));
    if (!answer.ok) throw new transports.SendFailure("not-sent", answer.error === "not-found" ? "not-found" : "denied", answer.error);
}

/** Sends one job's payload to the printer this pairing names. Throws a SendFailure saying how it failed. */
export async function sendToPrinter(pairing: Pairing, bytes: Uint8Array, env: Environment): Promise<void> {
    switch (pairing.transport) {
        case "usb":
            return transports.sendUsb(env.usb, pairing, bytes);
        case "serial":
            return transports.sendSerial(env.serial, pairing, bytes);
        case "bluetooth":
            return transports.sendBluetooth(env.bluetooth, pairing, bytes);
        case "desktop":
            return desktopSend(env.desktop, pairing.osPrinter, bytes);
        case "system": {
            const page = decodePageJob(bytes);
            if (!page || !env.printPage) throw new transports.SendFailure("not-sent", "unsupported");
            return env.printPage(page);
        }
    }
}
