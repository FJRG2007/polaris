// @vitest-environment jsdom
/**
 * What each browser can reach, the print dialog every device has, the desktop
 * app's installed printers, the pairings a device keeps, and the guesses made
 * from what a picked printer says about itself.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeFor, pageJob } from "@polaris/core/receipt-print";
import * as send from "@polaris-app/hospitality/src/device-print/send";
import * as pair from "@polaris-app/hospitality/src/device-print/pair";
import * as tx from "@polaris-app/hospitality/src/device-print/transports";
import * as pairings from "@polaris-app/hospitality/src/device-print/pairings";

const P1 = "0196f1d2-0000-7000-8000-0000000000b1";

function memory(): pairings.KeyValue & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}

describe("reach", () => {
    const base: send.Environment = { secure: true, appleMobile: false };
    const fake = {} as never;

    it("offers the network and the print dialog everywhere", () => {
        for (const env of [base, { ...base, secure: false }, { ...base, appleMobile: true }]) {
            expect(send.reach("lan", env)).toBe("ok");
            expect(send.reach("system", env)).toBe("ok");
        }
    });

    it("offers USB, serial and Bluetooth only where the browser has them, on a secure page", () => {
        expect(send.reach("usb", { ...base, usb: fake })).toBe("ok");
        expect(send.reach("serial", { ...base, serial: fake })).toBe("ok");
        expect(send.reach("bluetooth", { ...base, bluetooth: fake })).toBe("ok");
        expect(send.reach("usb", { ...base, secure: false, usb: fake })).toBe("insecure");
        expect(send.reach("usb", base)).toBe("browser");
        // Safari on an iPad has none of them: the screen says so in its own words.
        expect(send.reach("bluetooth", { ...base, appleMobile: true })).toBe("apple");
    });

    it("offers installed printers only in the desktop app", () => {
        expect(send.reach("desktop", base)).toBe("desktopOnly");
        expect(send.reach("desktop", { ...base, desktop: fake })).toBe("ok");
    });
});

describe("the print dialog", () => {
    afterEach(() => {
        document.head.innerHTML = "";
        document.body.innerHTML = "";
    });

    it("prints the ticket behind a print-only stylesheet and leaves the page as it was", async () => {
        document.body.innerHTML = "<main>till</main>";
        let during = "";
        const win = {
            print: vi.fn(() => {
                during = document.getElementById("polaris-print-root")?.textContent ?? "";
                window.dispatchEvent(new Event("afterprint"));
            }),
            addEventListener: window.addEventListener.bind(window),
            removeEventListener: window.removeEventListener.bind(window)
        };
        const job = pageJob({ blocks: [{ type: "text", text: "Caña 1,50 €" }] }, { paper: "58", codepage: "cp858" });
        await send.dialogPrint(job, document, win);
        expect(win.print).toHaveBeenCalledOnce();
        expect(during).toContain("Caña 1,50 €");
        expect(document.getElementById("polaris-print-root")).toBeNull();
        expect(document.head.querySelector("style")).toBeNull();
        expect(document.body.innerHTML).toBe("<main>till</main>");
    });

    it("sends a page job from the queue to the dialog, and refuses command bytes there", async () => {
        const printPage = vi.fn(async () => undefined);
        const page = encodeFor({ blocks: [{ type: "text", text: "Hola" }] }, { paper: "80", codepage: "cp858", commandSet: "page" });
        await send.sendToPrinter({ transport: "system" }, page, { secure: true, appleMobile: false, printPage });
        expect(printPage).toHaveBeenCalledWith(expect.objectContaining({ kind: "page", columns: 48 }));
        await expect(send.sendToPrinter({ transport: "system" }, Uint8Array.from([0x1b, 0x40]), { secure: true, appleMobile: false, printPage })).rejects.toMatchObject({ outcome: "not-sent", reason: "unsupported" });
    });
});

describe("the desktop app's installed printers", () => {
    const desktop = () => ({ list: vi.fn(), raw: vi.fn(async () => ({ ok: true })), page: vi.fn(async () => ({ ok: true })) });

    it("sends command bytes raw, as base64, to the named printer", async () => {
        const bridge = desktop();
        await send.sendToPrinter({ transport: "desktop", osPrinter: "XP-80C" }, Uint8Array.from([0x1b, 0x40, 0xa4]), { secure: true, appleMobile: false, desktop: bridge });
        expect(bridge.raw).toHaveBeenCalledWith("XP-80C", btoa(String.fromCharCode(0x1b, 0x40, 0xa4)));
        expect(bridge.page).not.toHaveBeenCalled();
    });

    it("sends a page job as an HTML document for the printer's driver", async () => {
        const bridge = desktop();
        const page = encodeFor({ blocks: [{ type: "text", text: "<b>x</b>" }] }, { paper: "80", codepage: "cp858", commandSet: "page" });
        await send.sendToPrinter({ transport: "desktop", osPrinter: "Star TSP143" }, page, { secure: true, appleMobile: false, desktop: bridge });
        const [printer, html] = bridge.page.mock.calls[0] as unknown as [string, string];
        expect(printer).toBe("Star TSP143");
        expect(html.startsWith("<!doctype html>")).toBe(true);
        expect(html).toContain("&#60;b&#62;x&#60;/b&#62;");
    });

    it("reads a refusal from the app as nothing sent", async () => {
        const bridge = { ...desktop(), raw: vi.fn(async () => ({ ok: false, error: "not-found" })) };
        await expect(send.sendToPrinter({ transport: "desktop", osPrinter: "Gone" }, Uint8Array.from([1]), { secure: true, appleMobile: false, desktop: bridge })).rejects.toMatchObject({ outcome: "not-sent", reason: "not-found" });
    });
});

describe("pairings kept on the device", () => {
    it("makes one holder id and keeps it", () => {
        const store = memory();
        const first = pairings.holderId(store);
        expect(first).toMatch(/^[0-9a-f]{32}$/);
        expect(pairings.holderId(store)).toBe(first);
        expect(pairings.holderId(null)).toBeNull();
    });

    it("saves, reads and forgets a printer's pairing, and reads anything broken as nothing", () => {
        const store = memory();
        pairings.savePairing(P1, { transport: "usb", vendorId: 0x0416, productId: 0x5011 }, store);
        expect(pairings.readPairings(store)).toEqual({ [P1]: { transport: "usb", vendorId: 0x0416, productId: 0x5011 } });
        pairings.forgetPairing(P1, store);
        expect(pairings.readPairings(store)).toEqual({});
        store.setItem("hospitality:print:pairings", "{not json");
        expect(pairings.readPairings(store)).toEqual({});
        store.setItem("hospitality:print:pairings", JSON.stringify({ [P1]: { transport: "usb", vendorId: "x" } }));
        expect(pairings.readPairings(store)).toEqual({});
    });

    it("survives storage that throws", () => {
        const broken: pairings.KeyValue = {
            getItem: () => {
                throw new Error("SecurityError");
            },
            setItem: () => {
                throw new Error("QuotaExceededError");
            }
        };
        expect(pairings.holderId(broken)).toBeNull();
        expect(pairings.readPairings(broken)).toEqual({});
        expect(pairings.savePairing(P1, { transport: "system" }, broken)).toBe(false);
    });
});

describe("picking a printer", () => {
    it("guesses Star from Star's USB vendor and ESC/POS for everything else, and the paper from the name", async () => {
        const device = (vendorId: number, productName: string) => ({ vendorId, productId: 1, productName, manufacturerName: "", serialNumber: "S" }) as unknown as tx.UsbDeviceLike;
        const usb = (d: tx.UsbDeviceLike): tx.UsbLike => ({ getDevices: async () => [], requestDevice: async () => d });
        expect(await pair.pickUsb(usb(device(0x0519, "TSP143IIIU")))).toMatchObject({ commandSet: "star", pairing: { vendorId: 0x0519, serialNumber: "S" } });
        expect(await pair.pickUsb(usb(device(0x0416, "POS-58")))).toMatchObject({ commandSet: "escpos", paper: "58", label: "USB POS-58" });
        expect(pair.paperFromName("XP-80C")).toBe("80");
        expect(pair.paperFromName("TM-T20II")).toBeNull();
    });

    it("treats a closed chooser as nothing picked, not an error", async () => {
        const closed = Object.assign(new Error("No device selected."), { name: "NotFoundError" });
        expect(await pair.pickUsb({ getDevices: async () => [], requestDevice: async () => Promise.reject(closed) })).toBeNull();
        expect(await pair.pickBluetooth({ requestDevice: async () => Promise.reject(closed) })).toBeNull();
        await expect(pair.pickUsb({ getDevices: async () => [], requestDevice: async () => Promise.reject(new Error("SecurityError")) })).rejects.toThrow();
    });

    it("asks Web Bluetooth for every printer service, and remembers the device for this page", async () => {
        const requestDevice = vi.fn(async () => ({ id: "bt-1", name: "MTP-58" }));
        const picked = await pair.pickBluetooth({ requestDevice });
        expect(requestDevice).toHaveBeenCalledWith({ acceptAllDevices: true, optionalServices: [...tx.BLE_PRINTER_SERVICES] });
        expect(picked).toMatchObject({ pairing: { transport: "bluetooth", deviceId: "bt-1", name: "MTP-58" }, paper: "58" });
    });

    it("lets a Bluetooth printer paired with the system be picked as a serial port", async () => {
        const requestPort = vi.fn(async () => ({ getInfo: () => ({ bluetoothServiceClassId: tx.SPP_UUID }) }) as unknown as tx.SerialPortLike);
        const picked = await pair.pickSerial({ getPorts: async () => [], requestPort }, 115200);
        expect(requestPort).toHaveBeenCalledWith({ allowedBluetoothServiceClassIds: [tx.SPP_UUID] });
        expect(picked?.pairing).toEqual({ transport: "serial", baudRate: 115200, bluetoothServiceClassId: tx.SPP_UUID });
    });
});
